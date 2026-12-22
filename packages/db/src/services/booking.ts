import { karachiDate, normalizePhone } from "@delta/core";
import { TraxAdapter, TRAX_PRODUCT_TYPES, TRAX_SHIPPING_MODES, type TraxCity, type TraxPickupAddress } from "@delta/integrations";
import { getDb } from "../client";
import { audit, BusinessError, newId, requirePerm, type Ctx } from "../context";
import { liveCourierAdapter } from "./sync";
import { linkShipment, upsertShipment } from "./couriers";

/** Booking from the app (phase 2). Trax/Sonic only for now; every call goes through the adapter and is audited. */
export const TRAX_COURIER_ID = "courier-trax";

export interface BookingInput {
  orderRef: string;
  name: string;
  phone: string;
  phone2?: string;
  email?: string;
  address: string;
  city: string;
  codRupees: number;
  description: string;
  quantity: number;
  weightKg: number;
  productTypeId: number;
  shippingModeId: number;
  pickupAddressId: number;
  instructions?: string;
  openShipment?: boolean;
}

export interface BookingRow {
  _id: string;
  orgId: string;
  courierId: string;
  orderRef: string;
  cn: string | null;
  status: "pending" | "booked" | "failed" | "cancelled";
  error?: string | null;
  input: BookingInput;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const bcol = async () => (await getDb()).collection<BookingRow>("bookings");

async function trax(ctx: Ctx) {
  const a = await liveCourierAdapter(ctx.orgId, TRAX_COURIER_ID);
  if (!(a instanceof TraxAdapter)) throw new BusinessError("Trax adapter is not available");
  return a;
}

/** Cities + pickup addresses for the booking forms. */
export async function bookingFormData(ctx: Ctx): Promise<{ ok: true; cities: TraxCity[]; pickups: TraxPickupAddress[] } | { ok: false; error: string }> {
  requirePerm(ctx, "shipments:manage");
  try {
    const a = await trax(ctx);
    const [cities, pickups] = await Promise.all([a.fetchCities(), a.fetchPickupAddresses()]);
    return { ok: true, cities, pickups };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Local mobile format Sonic wants: 03001234567. */
export function toLocalPhone(p: string): string {
  const n = normalizePhone(p); // last 10 digits without country/trunk prefix
  if (!n || !/^3\d{9}$/.test(n)) throw new BusinessError(`Phone "${p}" is not a valid Pakistani mobile number (expected 03XX-XXXXXXX)`);
  return "0" + n;
}

function findCity(cities: TraxCity[], name: string): TraxCity {
  const key = name.trim().toLowerCase();
  const hits = cities.filter((c) => c.name.trim().toLowerCase() === key);
  if (!hits.length) throw new BusinessError(`City "${name}" is not in Sonic's city list`);
  if (hits.length > 1) throw new BusinessError(`City "${name}" is ambiguous in Sonic's list (${hits.length} matches)`);
  return hits[0]!;
}

/** Validate a booking input and turn it into the adapter request. Pure apart from the lookups passed in. */
export function buildRequest(input: BookingInput, cities: TraxCity[], pickups: TraxPickupAddress[]) {
  const orderRef = input.orderRef.trim();
  if (!orderRef) throw new BusinessError("Order reference is required (it stops double-booking)");
  if (orderRef.length > 100) throw new BusinessError("Order reference is over 100 characters");
  const name = input.name.trim();
  if (!name || name.length > 100) throw new BusinessError("Consignee name is required (max 100 characters)");
  const address = input.address.trim();
  if (!address || address.length > 190) throw new BusinessError("Address is required (max 190 characters)");
  const description = input.description.trim();
  if (!description || description.length > 190) throw new BusinessError("Item description is required (max 190 characters)");
  if (!Number.isFinite(input.codRupees) || input.codRupees < 0 || !Number.isInteger(input.codRupees)) throw new BusinessError("COD must be a whole number of rupees (0 or more)");
  if (!Number.isInteger(input.quantity) || input.quantity < 1) throw new BusinessError("Quantity must be at least 1");
  if (!Number.isFinite(input.weightKg) || input.weightKg <= 0 || input.weightKg > 50) throw new BusinessError("Weight must be between 0 and 50 kg");
  if (!TRAX_PRODUCT_TYPES[input.productTypeId]) throw new BusinessError("Unknown product type");
  const modeName = TRAX_SHIPPING_MODES[input.shippingModeId];
  if (!modeName) throw new BusinessError("Unknown shipping mode");
  const pickup = pickups.find((p) => p.id === input.pickupAddressId);
  if (!pickup) throw new BusinessError("Pickup address not found in Sonic");
  const city = findCity(cities, input.city);
  const regular = city.delivery["Regular"] ?? [];
  if (!regular.length) throw new BusinessError(`Sonic does not deliver Regular parcels to ${city.name}`);
  if (!regular.some((m) => m.toLowerCase() === modeName.toLowerCase())) throw new BusinessError(`${modeName} is not available to ${city.name}. Available: ${regular.join(", ")}`);
  const email = input.email?.trim() || pickup.email; // Sonic requires an email; WhatsApp orders rarely have one
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) throw new BusinessError("A valid email is required (add one, or set an email on the Sonic pickup address)");
  return {
    cityName: city.name,
    req: {
      orderRef,
      consignee: { name, phone: toLocalPhone(input.phone), phone2: input.phone2?.trim() ? toLocalPhone(input.phone2) : undefined, email, address, cityId: city.id },
      codRupees: input.codRupees,
      weightKg: input.weightKg,
      description,
      quantity: input.quantity,
      productTypeId: input.productTypeId,
      shippingModeId: input.shippingModeId,
      pickupAddressId: pickup.id,
      pickupDate: karachiDate(),
      instructions: input.instructions?.trim() || undefined,
      openShipment: input.openShipment,
    },
  };
}

export interface BookOutcome {
  orderRef: string;
  ok: boolean;
  cn?: string;
  error?: string;
}

/** Book one parcel. Refuses an order reference that is already booked (or was submitted in the last 10 minutes). */
export async function bookOne(ctx: Ctx, input: BookingInput, pre?: { cities: TraxCity[]; pickups: TraxPickupAddress[] }): Promise<BookOutcome> {
  requirePerm(ctx, "shipments:manage");
  const orderRef = input.orderRef.trim();
  try {
    const a = await trax(ctx);
    const cities = pre?.cities ?? (await a.fetchCities());
    const pickups = pre?.pickups ?? (await a.fetchPickupAddresses());
    const { req, cityName } = buildRequest(input, cities, pickups);
    const col = await bcol();
    const clash = await col.findOne({ orgId: ctx.orgId, courierId: TRAX_COURIER_ID, orderRef, $or: [{ status: "booked" }, { status: "pending", createdAt: { $gt: new Date(Date.now() - 10 * 60_000) } }] });
    if (clash) throw new BusinessError(clash.status === "booked" ? `${orderRef} is already booked as CN ${clash.cn}` : `${orderRef} was submitted a moment ago — check the Sonic portal before retrying`);
    const now = new Date();
    const id = newId();
    await col.insertOne({ _id: id, orgId: ctx.orgId, courierId: TRAX_COURIER_ID, orderRef, cn: null, status: "pending", input, createdBy: ctx.userId, createdAt: now, updatedAt: now });
    try {
      const r = await a.book(req);
      await col.updateOne({ _id: id }, { $set: { cn: r.cn, status: "booked", updatedAt: new Date() } });
      // Sonic has the parcel now. Local bookkeeping problems must not look like a failed booking.
      try {
        await upsertShipment(ctx, TRAX_COURIER_ID, { cn: r.cn, providerStatus: "Booked", orderRef, codMinor: req.codRupees * 100, consignee: { name: req.consignee.name, phone: req.consignee.phone, city: cityName }, bookedAt: now.toISOString(), events: [{ providerStatus: "Booked", at: now.toISOString() }] }, "api");
        await audit(ctx, "shipment.book", "shipment", r.cn, null, { provider: "trax", orderRef, codRupees: req.codRupees, city: cityName });
      } catch (e2) {
        console.error("[booking] booked at Sonic but local save failed", r.cn, e2);
      }
      return { orderRef, ok: true, cn: r.cn };
    } catch (e) {
      if ((await col.findOne({ _id: id }))?.status === "booked") throw e;
      // A timeout may mean Sonic did book it; keep the row "pending" so a quick retry is blocked. Real rejections are marked failed.
      const rejected = /rejected the booking/.test((e as Error).message);
      await col.updateOne({ _id: id }, { $set: { status: rejected ? "failed" : "pending", error: (e as Error).message, updatedAt: new Date() } });
      throw e;
    }
  } catch (e) {
    const msg = e instanceof BusinessError || e instanceof Error ? e.message : String(e);
    return { orderRef, ok: false, error: msg };
  }
}

/** Dry-run of bulk rows: validation only, nothing is sent to Sonic. */
export async function validateRows(ctx: Ctx, rows: BookingInput[]): Promise<{ orderRef: string; error?: string }[]> {
  requirePerm(ctx, "shipments:manage");
  const a = await trax(ctx);
  const [cities, pickups] = await Promise.all([a.fetchCities(), a.fetchPickupAddresses()]);
  const col = await bcol();
  const booked = new Set((await col.find({ orgId: ctx.orgId, courierId: TRAX_COURIER_ID, status: "booked", orderRef: { $in: rows.map((r) => r.orderRef.trim()) } }).toArray()).map((b) => b.orderRef));
  const seen = new Set<string>();
  return rows.map((r) => {
    const orderRef = r.orderRef.trim();
    try {
      buildRequest(r, cities, pickups);
      if (booked.has(orderRef)) throw new BusinessError("Already booked");
      if (seen.has(orderRef)) throw new BusinessError("Duplicate order reference in this batch");
      seen.add(orderRef);
      return { orderRef };
    } catch (e) {
      return { orderRef, error: (e as Error).message };
    }
  });
}

/** Book rows one by one (a failure never stops the rest). Capped so a request can't run for minutes. */
export async function bookMany(ctx: Ctx, rows: BookingInput[]): Promise<BookOutcome[]> {
  requirePerm(ctx, "shipments:manage");
  if (rows.length > 40) throw new BusinessError("Book at most 40 parcels at a time");
  const a = await trax(ctx);
  const pre = { cities: await a.fetchCities(), pickups: await a.fetchPickupAddresses() };
  const out: BookOutcome[] = [];
  for (const r of rows) out.push(await bookOne(ctx, r, pre));
  await audit(ctx, "shipment.book_bulk", "courier", TRAX_COURIER_ID, null, { total: rows.length, booked: out.filter((o) => o.ok).length });
  return out;
}

/** Cancel at Sonic, then mark cancelled locally. Sonic decides whether the parcel can still be cancelled. */
export async function cancelBooking(ctx: Ctx, cn: string) {
  requirePerm(ctx, "shipments:manage");
  const a = await trax(ctx);
  const r = await a.cancelBooking(cn);
  if (!r.ok) throw new BusinessError(`Sonic: ${r.error}`);
  const db = await getDb();
  await db.collection("shipments").updateOne({ orgId: ctx.orgId, courierId: TRAX_COURIER_ID, cn }, { $set: { normalizedStatus: "cancelled", providerStatus: "Cancelled", updatedAt: new Date() } });
  await (await bcol()).updateOne({ orgId: ctx.orgId, courierId: TRAX_COURIER_ID, cn }, { $set: { status: "cancelled", updatedAt: new Date() } });
  await audit(ctx, "shipment.cancel", "shipment", cn, null, { provider: "trax" });
}

export async function recentBookings(ctx: Ctx, limit = 30) {
  requirePerm(ctx, "shipments:manage");
  return (await bcol()).find({ orgId: ctx.orgId, courierId: TRAX_COURIER_ID }).sort({ createdAt: -1 }).limit(limit).toArray();
}

export async function airWaybill(ctx: Ctx, cn: string, type: 0 | 1 = 1) {
  requirePerm(ctx, "shipments:view");
  return (await trax(ctx)).fetchAirWaybill(cn, type);
}

// ---------------- Booking from a manual order ----------------

export interface ManualBookingExtra {
  productTypeId: number;
  shippingModeId: number;
  pickupAddressId: number;
  weightKg: number;
  email?: string;
  instructions?: string;
  openShipment?: boolean;
}

type OrderLike = { name: string; customer: { name: string; phone: string; address: string; city: string }; lineItems: { title: string; quantity: number }[]; totalMinor: number };

/** Order → the booking input Sonic needs. The order number is the Sonic order id (its per-shipper uniqueness stops double booking). */
export function manualOrderToBooking(order: OrderLike, extra: ManualBookingExtra): BookingInput {
  const description = order.lineItems.map((li) => `${li.title} x${li.quantity}`).join(", ").slice(0, 190) || "Parcel";
  return {
    orderRef: order.name,
    name: order.customer.name,
    phone: order.customer.phone,
    email: extra.email,
    address: order.customer.address,
    city: order.customer.city,
    codRupees: order.totalMinor / 100,
    description,
    quantity: order.lineItems.reduce((t, li) => t + li.quantity, 0) || 1,
    weightKg: extra.weightKg,
    productTypeId: extra.productTypeId,
    shippingModeId: extra.shippingModeId,
    pickupAddressId: extra.pickupAddressId,
    instructions: extra.instructions,
    openShipment: extra.openShipment,
  };
}

/** Attach the booked shipment to its order (exact COGS from Stock) and remember it on the order. */
export async function linkBookedOrder(ctx: Ctx, orderId: string, cn: string) {
  const db = await getDb();
  const sh = await db.collection("shipments").findOne({ orgId: ctx.orgId, courierId: TRAX_COURIER_ID, cn });
  if (!sh) throw new BusinessError(`Shipment not found for CN ${cn}`);
  await linkShipment(ctx, String(sh._id), orderId, "app_booking", 1, true);
  await db.collection("orders").updateOne({ _id: orderId as never, orgId: ctx.orgId }, { $set: { shipmentId: String(sh._id), updatedAt: new Date() } });
}

export async function bookManualOrder(ctx: Ctx, orderId: string, extra: ManualBookingExtra): Promise<BookOutcome & { linked?: boolean }> {
  requirePerm(ctx, "shipments:manage");
  const db = await getDb();
  const order = await db.collection("orders").findOne({ _id: orderId as never, orgId: ctx.orgId, source: "manual" });
  if (!order) throw new BusinessError("Manual order not found");
  if (order.status === "cancelled") throw new BusinessError("This order is cancelled");
  if (order.shipmentId) throw new BusinessError("This order is already booked");
  const outcome = await bookOne(ctx, manualOrderToBooking(order as never, extra));
  if (!outcome.ok || !outcome.cn) return outcome;
  // Sonic has the parcel; a linking problem must never look like a failed booking.
  try {
    await linkBookedOrder(ctx, orderId, outcome.cn);
    return { ...outcome, linked: true };
  } catch (e) {
    console.error("[booking] booked but could not link order", orderId, outcome.cn, e);
    return { ...outcome, linked: false };
  }
}
