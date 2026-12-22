import { computeOrderTotals, formatOrderName, normalizeStoreName, storePrefix, type OrderItemInput } from "@delta/core";
import { getDb } from "../client";
import { audit, BusinessError, newId, requirePerm, type Ctx } from "../context";

/** Orders typed in by hand (WhatsApp / social inboxes). Same `orders` collection as Shopify, so matching and COGS just work. */
export interface ManualOrderInput {
  storeName: string;
  confirmNewStore?: boolean;
  customer: { name: string; phone: string; address: string; city: string };
  items: OrderItemInput[];
  codMinor?: number;
  note?: string;
}

const PERM = "shipments:manage";

export async function listStoreNames(ctx: Ctx): Promise<{ id: string; name: string; platform: string }[]> {
  const rows = await (await getDb()).collection("stores").find({ orgId: ctx.orgId }).sort({ name: 1 }).toArray();
  return rows.map((s) => ({ id: String(s._id), name: String(s.name), platform: String(s.platform ?? "") }));
}

/** Match a typed store name (case/spacing-insensitive) or create a `manual` store. A new name needs `confirmNew`. */
export async function findOrCreateManualStore(ctx: Ctx, name: string, opts: { confirmNew?: boolean; perm?: string } = {}): Promise<{ storeId: string; created: boolean }> {
  requirePerm(ctx, opts.perm ?? PERM);
  const clean = name.trim().replace(/\s+/g, " ");
  const key = normalizeStoreName(clean);
  if (!key) throw new BusinessError("Store / channel name is required");
  if (clean.length > 60) throw new BusinessError("Name is over 60 characters");
  const db = await getDb();
  const hit = (await db.collection("stores").find({ orgId: ctx.orgId }).toArray()).find((s) => normalizeStoreName(String(s.name)) === key);
  if (hit) return { storeId: String(hit._id), created: false };
  if (!opts.confirmNew) throw new BusinessError(`NEW_STORE: ${clean}`);
  const id = newId();
  await db.collection("stores").insertOne({ _id: id as never, orgId: ctx.orgId, name: clean, nameKey: key, platform: "manual", projectId: null, status: "active", createdAt: new Date() });
  await audit(ctx, "store.create", "store", id, null, { name: clean, platform: "manual" });
  return { storeId: id, created: true };
}

/** Atomic per-store sequence, so concurrent saves never share an order number. */
async function nextOrderName(storeId: string, storeName: string): Promise<string> {
  const db = await getDb();
  const c = await db.collection<{ _id: string; seq: number }>("counters").findOneAndUpdate({ _id: `order-seq:${storeId}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: "after" });
  return formatOrderName(storePrefix(storeName), c!.seq);
}

function validate(input: ManualOrderInput) {
  const c = input.customer;
  if (!c.name.trim()) throw new BusinessError("Customer name is required");
  if (!c.phone.trim()) throw new BusinessError("Customer phone is required");
  if (!c.address.trim()) throw new BusinessError("Customer address is required");
  if (!c.city.trim()) throw new BusinessError("Customer city is required");
  try {
    return computeOrderTotals(input.items, input.codMinor);
  } catch (e) {
    throw new BusinessError((e as Error).message);
  }
}

/** Line items for the order doc; unit cost is copied from Stock when the SKU exists (otherwise COGS stays estimated). */
async function buildLines(ctx: Ctx, items: OrderItemInput[]) {
  const db = await getDb();
  const out = [];
  for (const it of items) {
    const sku = it.sku?.trim().toUpperCase() || undefined;
    const stock = sku ? await db.collection("stock_items").findOne({ orgId: ctx.orgId, sku }) : null;
    out.push({ sku, title: it.title.trim() || sku || "Item", quantity: it.quantity, priceMinor: it.priceMinor, ...(stock?.avgCostMinor != null ? { unitCostMinor: stock.avgCostMinor as number } : {}) });
  }
  return out;
}

const customerDoc = (c: ManualOrderInput["customer"]) => ({ name: c.name.trim(), phone: c.phone.trim(), address: c.address.trim(), city: c.city.trim() });

export async function createManualOrder(ctx: Ctx, input: ManualOrderInput): Promise<{ orderId: string; name: string }> {
  requirePerm(ctx, PERM);
  const totals = validate(input);
  const { storeId } = await findOrCreateManualStore(ctx, input.storeName, { confirmNew: input.confirmNewStore });
  const db = await getDb();
  const store = await db.collection("stores").findOne({ _id: storeId as never });
  const name = await nextOrderName(storeId, String(store!.name));
  const id = newId();
  const now = new Date();
  await db.collection("orders").insertOne({
    _id: id as never, orgId: ctx.orgId, storeId, externalId: `manual:${id}`, source: "manual", name,
    createdAt: now, updatedAtShop: now, cancelledAt: null, financialStatus: "pending", paymentMethod: "cod",
    totalMinor: totals.totalMinor, subtotalMinor: totals.subtotalMinor, discountsMinor: Math.max(0, totals.subtotalMinor - totals.totalMinor), taxesMinor: 0, shippingMinor: 0,
    customer: customerDoc(input.customer), lineItems: await buildLines(ctx, input.items), trackingNumbers: [],
    status: "open", note: input.note?.trim() || null, shipmentId: null, createdBy: ctx.userId, updatedAt: now,
  });
  await audit(ctx, "order.create", "order", id, null, { name, storeId, totalMinor: totals.totalMinor });
  return { orderId: id, name };
}

async function loadEditable(ctx: Ctx, orderId: string) {
  const db = await getDb();
  const o = await db.collection("orders").findOne({ _id: orderId as never, orgId: ctx.orgId, source: "manual" });
  if (!o) throw new BusinessError("Manual order not found");
  if (o.shipmentId) throw new BusinessError("Already booked — cancel and re-create");
  if (o.status === "cancelled") throw new BusinessError("This order is cancelled");
  return o;
}

export async function updateManualOrder(ctx: Ctx, orderId: string, input: ManualOrderInput): Promise<void> {
  requirePerm(ctx, PERM);
  const before = await loadEditable(ctx, orderId);
  const totals = validate(input);
  const { storeId } = await findOrCreateManualStore(ctx, input.storeName, { confirmNew: input.confirmNewStore });
  if (storeId !== before.storeId) throw new BusinessError("Change of store is not supported — cancel and re-create the order");
  const db = await getDb();
  await db.collection("orders").updateOne({ _id: orderId as never }, { $set: {
    totalMinor: totals.totalMinor, subtotalMinor: totals.subtotalMinor, discountsMinor: Math.max(0, totals.subtotalMinor - totals.totalMinor),
    customer: customerDoc(input.customer), lineItems: await buildLines(ctx, input.items), note: input.note?.trim() || null, updatedAt: new Date(),
  } });
  await audit(ctx, "order.update", "order", orderId, { totalMinor: before.totalMinor }, { totalMinor: totals.totalMinor });
}

export async function cancelManualOrder(ctx: Ctx, orderId: string, reason: string): Promise<void> {
  requirePerm(ctx, PERM);
  const o = await loadEditable(ctx, orderId);
  if (!reason.trim()) throw new BusinessError("A reason is required");
  await (await getDb()).collection("orders").updateOne({ _id: orderId as never }, { $set: { status: "cancelled", cancelledAt: new Date(), cancelReason: reason.trim(), updatedAt: new Date() } });
  await audit(ctx, "order.cancel", "order", orderId, { status: o.status }, { status: "cancelled", reason: reason.trim() });
}

/** Channels are the non-Shopify stores (WhatsApp, Instagram…): same `stores` collection, platform "manual". */
export async function createChannel(ctx: Ctx, name: string) {
  const r = await findOrCreateManualStore(ctx, name, { confirmNew: true });
  if (!r.created) throw new BusinessError("A store or channel with that name already exists");
  return r.storeId;
}

export async function renameChannel(ctx: Ctx, id: string, name: string) {
  requirePerm(ctx, PERM);
  const clean = name.trim().replace(/\s+/g, " ");
  const key = normalizeStoreName(clean);
  if (!key) throw new BusinessError("Channel name is required");
  if (clean.length > 60) throw new BusinessError("Name is over 60 characters");
  const db = await getDb();
  const cur = await db.collection("stores").findOne({ _id: id as never, orgId: ctx.orgId });
  if (!cur) throw new BusinessError("Channel not found");
  if (cur.platform !== "manual") throw new BusinessError("Only channels can be renamed here; Shopify stores take their name from Shopify");
  const clash = (await db.collection("stores").find({ orgId: ctx.orgId }).toArray()).find((s) => String(s._id) !== id && normalizeStoreName(String(s.name)) === key);
  if (clash) throw new BusinessError("A store or channel with that name already exists");
  await db.collection("stores").updateOne({ _id: id as never }, { $set: { name: clean, nameKey: key } });
  await audit(ctx, "store.rename", "store", id, { name: cur.name }, { name: clean });
}

/** Deletes a channel nobody has used yet. Anything with history (orders, shipments, expenses, ad spend, ledger) keeps it. */
export async function deleteChannel(ctx: Ctx, id: string) {
  requirePerm(ctx, PERM);
  const db = await getDb();
  const cur = await db.collection("stores").findOne({ _id: id as never, orgId: ctx.orgId });
  if (!cur) throw new BusinessError("Channel not found");
  if (cur.platform !== "manual") throw new BusinessError("Shopify stores cannot be deleted here");
  for (const c of ["orders", "shipments", "expenses", "ad_spend_daily", "journal_lines"]) {
    if (await db.collection(c).findOne({ orgId: ctx.orgId, storeId: id })) throw new BusinessError(`"${cur.name}" is already used in ${c.replace("_", " ")}. Rename it instead.`);
  }
  await db.collection("stores").deleteOne({ _id: id as never });
  await audit(ctx, "store.delete", "store", id, { name: cur.name }, null);
}
