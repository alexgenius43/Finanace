/**
 * Behaviour check for manual stores/orders against a SCRATCH database (dropped at the end).
 *   MONGODB_DB=delta_finance_check pnpm exec tsx --env-file=<path to .env> scripts/manual-orders-check.ts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { karachiDate } from "@delta/core";
import { addManualAdSpend, closeDb, createAdAccount, createExpense, getDb, getProfileFor, ORG_ID, overrideAdSpend, post, reassignAdSpend, systemCtx, updateExpense, voidExpense } from "../src";
import { linkBookedOrder, manualOrderToBooking } from "../src/services/booking";
import { cancelManualOrder, createManualOrder, findOrCreateManualStore, listStoreNames, updateManualOrder, type ManualOrderInput } from "../src/services/manual-orders";

const rejects = async (p: Promise<unknown>, re: RegExp, label: string) => {
  try {
    await p;
  } catch (e) {
    assert.match((e as Error).message, re, label);
    return;
  }
  assert.fail(`${label}: expected a rejection`);
};

async function main() {
  assert.equal(process.env.MONGODB_DB, "delta_finance_check", "refusing to run outside the scratch database");
  const db = await getDb();
  await db.dropDatabase();
  execFileSync("pnpm", ["exec", "tsx", "scripts/seed.ts"], { stdio: "ignore", env: process.env }); // profile, accounts, schema
  const ctx = systemCtx("check");
  const order = (over: Partial<ManualOrderInput> = {}): ManualOrderInput => ({
    storeName: "Delta WA",
    confirmNewStore: true,
    customer: { name: "Ayesha", phone: "03001234567", address: "House 1, Street 2", city: "Karachi" },
    items: [{ sku: "SHAWL-BLK", title: "Black shawl", quantity: 2, priceMinor: 150_000 }],
    ...over,
  });

  // stores: case/space-insensitive reuse, confirmation for new names
  const a = await findOrCreateManualStore(ctx, "Delta WA", { confirmNew: true });
  assert.equal(a.created, true);
  const b = await findOrCreateManualStore(ctx, "  delta   wa ");
  assert.deepEqual([b.storeId, b.created], [a.storeId, false], "same store by another spelling");
  await rejects(findOrCreateManualStore(ctx, "Brand New Store"), /^NEW_STORE: Brand New Store/, "new store needs confirmation");
  await rejects(findOrCreateManualStore(ctx, "   ", { confirmNew: true }), /Store( \/ channel)? name is required/, "empty store name");
  assert.equal((await listStoreNames(ctx)).filter((s) => s.name === "Delta WA").length, 1);

  // an unknown SKU saves; a known SKU gets its cost from Stock
  const unknown = await createManualOrder(ctx, order());
  assert.match(unknown.name, /^DEL-0001$/);
  let doc = await db.collection("orders").findOne({ _id: unknown.orderId as never });
  assert.equal(doc?.lineItems[0].unitCostMinor, undefined);
  assert.equal(doc?.totalMinor, 300_000);
  assert.equal(doc?.source, "manual");
  await db.collection("stock_items").insertOne({ _id: "s1" as never, orgId: ORG_ID, sku: "SHAWL-BLK", title: "Black shawl", onHand: 10, valueMinor: 500_000, avgCostMinor: 50_000 });
  const known = await createManualOrder(ctx, order());
  doc = await db.collection("orders").findOne({ _id: known.orderId as never });
  assert.equal(doc?.lineItems[0].unitCostMinor, 50_000);

  // 20 concurrent orders in one store never share a number
  const many = await Promise.all(Array.from({ length: 20 }, () => createManualOrder(ctx, order())));
  assert.equal(new Set(many.map((m) => m.name)).size, 20, "distinct order numbers");

  // validation
  await rejects(createManualOrder(ctx, order({ items: [] })), /Add at least one item/, "no items");
  await rejects(createManualOrder(ctx, order({ items: [{ title: "x", quantity: 0, priceMinor: 100 }] })), /Quantity/, "qty 0");
  await rejects(createManualOrder(ctx, order({ items: [{ title: "x", quantity: 1, priceMinor: -5 }] })), /Price cannot be negative/, "negative price");
  await rejects(createManualOrder(ctx, order({ codMinor: -1 })), /COD cannot be negative/, "negative COD");
  await rejects(createManualOrder(ctx, order({ customer: { name: "", phone: "1", address: "", city: "" } })), /Customer name/, "customer required");

  // edit, COD override, then the booked lock
  await updateManualOrder(ctx, known.orderId, order({ codMinor: 250_000 }));
  doc = await db.collection("orders").findOne({ _id: known.orderId as never });
  assert.equal(doc?.totalMinor, 250_000);
  await db.collection("orders").updateOne({ _id: known.orderId as never }, { $set: { shipmentId: "ship-1" } });
  await rejects(updateManualOrder(ctx, known.orderId, order()), /Already booked/, "edit after booking");
  await rejects(cancelManualOrder(ctx, known.orderId, "x"), /Already booked/, "cancel after booking");

  // booking: order → Trax input, and auto-link after the shipment exists
  const bookable = await createManualOrder(ctx, order({ items: [{ sku: "SHAWL-BLK", title: "Black shawl", quantity: 2, priceMinor: 150_000 }, { title: "Box", quantity: 1, priceMinor: 20_000 }] }));
  const bdoc = await db.collection("orders").findOne({ _id: bookable.orderId as never });
  const extra = { productTypeId: 1, shippingModeId: 1, pickupAddressId: 3012, weightKg: 0.5 };
  const bi = manualOrderToBooking(bdoc as never, extra);
  assert.equal(bi.orderRef, bookable.name);
  assert.equal(bi.codRupees, 3200);
  assert.equal(bi.quantity, 3);
  assert.match(bi.description, /Black shawl x2/);
  assert.equal(bi.name, "Ayesha");
  assert.equal(bi.city, "Karachi");
  await db.collection("shipments").insertOne({ _id: "ship-b" as never, orgId: ORG_ID, courierId: "courier-trax", provider: "trax", cn: "25000000000001", orderRef: bookable.name, orderId: null, storeId: null, codAmountMinor: 320_000, normalizedStatus: "booked", settlementId: null, bookedAt: new Date(), bookedDate: "2026-12-22" });
  await linkBookedOrder(ctx, bookable.orderId, "25000000000001");
  const sdoc = await db.collection("shipments").findOne({ _id: "ship-b" as never });
  assert.equal(sdoc?.orderId, bookable.orderId);
  assert.equal(sdoc?.cogsMinor, undefined, "an item without a Stock cost keeps COGS estimated");
  assert.equal((await db.collection("orders").findOne({ _id: bookable.orderId as never }))?.shipmentId, "ship-b");
  const exactOrder = await createManualOrder(ctx, order());
  await db.collection("shipments").insertOne({ _id: "ship-c" as never, orgId: ORG_ID, courierId: "courier-trax", provider: "trax", cn: "25000000000002", orderRef: exactOrder.name, orderId: null, storeId: null, codAmountMinor: 300_000, normalizedStatus: "booked", settlementId: null, bookedAt: new Date(), bookedDate: "2026-12-22" });
  await linkBookedOrder(ctx, exactOrder.orderId, "25000000000002");
  assert.equal((await db.collection("shipments").findOne({ _id: "ship-c" as never }))?.cogsMinor, 100_000, "exact COGS = 2 x 50,000 from Stock");
  await rejects(linkBookedOrder(ctx, exactOrder.orderId, "25999999999999"), /Shipment not found/, "unknown CN");

  // cancel needs a reason and sticks
  await rejects(cancelManualOrder(ctx, unknown.orderId, " "), /reason/i, "cancel needs a reason");
  await cancelManualOrder(ctx, unknown.orderId, "customer changed mind");
  doc = await db.collection("orders").findOne({ _id: unknown.orderId as never });
  assert.equal(doc?.status, "cancelled");

  // manual ad spend: store required, posted to the ledger, editable, deletable, closed periods refused
  const today = karachiDate();
  const store = await db.collection("stores").findOne({ orgId: ORG_ID, name: "Delta WA" });
  const adId = await addManualAdSpend(ctx, { date: today, amountMinor: 500_000, storeName: "delta wa", label: "Reel boost", note: "Instagram" });
  let ad = await db.collection("ad_spend_daily").findOne({ _id: adId as never });
  assert.equal(ad?.postedMinor, 500_000);
  assert.equal(ad?.storeId, String(store?._id));
  assert.equal(ad?.source, "manual");
  assert.ok(await db.collection("journal_lines").findOne({ orgId: ORG_ID, storeId: String(store?._id), refId: { $regex: `^${adId}` } }), "ledger line carries the store");
  await rejects(addManualAdSpend(ctx, { date: today, amountMinor: 0, storeName: "Delta WA", note: "x" }), /Amount must be more than zero/, "zero spend");
  await rejects(addManualAdSpend(ctx, { date: today, amountMinor: 100, storeName: " ", note: "x" }), /Store( \/ channel)? name is required/, "store required");
  await rejects(addManualAdSpend(ctx, { date: today, amountMinor: 100, storeName: "Nowhere", note: "x" }), /^NEW_STORE/, "unknown store needs confirmation");
  await rejects(addManualAdSpend(ctx, { date: "2026-13-40", amountMinor: 100, storeName: "Delta WA", note: "x" }), /valid date/, "bad date");
  await overrideAdSpend(ctx, adId, { amountMinor: 300_000, note: "corrected" });
  ad = await db.collection("ad_spend_daily").findOne({ _id: adId as never });
  assert.equal(ad?.postedMinor, 300_000);
  await overrideAdSpend(ctx, adId, { remove: true, note: "wrong entry" });
  ad = await db.collection("ad_spend_daily").findOne({ _id: adId as never });
  assert.equal(ad?.postedMinor, 0);
  assert.ok(ad?.deletedAt);
  // multiple ad accounts + moving spend between stores/accounts
  const acc2 = await createAdAccount(ctx, { label: "Second account", externalId: "9876543210", syncFromMeta: true });
  await rejects(createAdAccount(ctx, { label: "second ACCOUNT" }), /already exists/, "dup account name");
  await rejects(addManualAdSpend(ctx, { date: today, amountMinor: 100, storeName: "Delta WA", adAccountId: "nope", note: "x" }), /Ad account not found/, "unknown account");
  const mv = await addManualAdSpend(ctx, { date: today, amountMinor: 200_000, storeName: "Delta WA", adAccountId: acc2, note: "m" });
  assert.equal((await db.collection("ad_spend_daily").findOne({ _id: mv as never }))?.adAccountId, acc2);
  await rejects(overrideAdSpend(ctx, mv, { amountMinor: 5, note: "" }), /reason/i, "edit still needs a reason");
  await reassignAdSpend(ctx, mv, { storeName: "adacct store", confirmNewStore: true, adAccountId: "adacct-main", note: "moved" });
  const mvd = await db.collection("ad_spend_daily").findOne({ _id: mv as never });
  assert.equal(mvd?.adAccountId, "adacct-main");
  assert.notEqual(mvd?.storeId, String(store?._id));
  assert.equal(mvd?.postedMinor, 200_000);
  await overrideAdSpend(ctx, mv, { remove: true, note: "" });
  assert.equal((await db.collection("ad_spend_daily").findOne({ _id: mv as never }))?.postedMinor, 0, "delete without a reason");
  await db.collection("periods").updateOne({ orgId: ORG_ID, periodId: "2026-11" }, { $set: { status: "closed" } }, { upsert: true });
  await rejects(addManualAdSpend(ctx, { date: "2026-11-05", amountMinor: 100, storeName: "Delta WA", note: "x" }), /period .* is not open/i, "closed period add");
  const open = await addManualAdSpend(ctx, { date: today, amountMinor: 1_000, storeName: "Delta WA", note: "y" });
  await db.collection("ad_spend_daily").updateOne({ _id: open as never }, { $set: { date: "2026-11-05" } });
  await rejects(overrideAdSpend(ctx, open, { amountMinor: 5, note: "z" }), /period .* is not open/i, "closed period edit");

  // expenses: store required for store-attributable categories; edit/void reverse the ledger; pending/closed refused
  await rejects(createExpense(ctx, { categoryKey: "ads", amount: "100", date: today, payee: "Meta" }), /Choose a store/, "store required for ads");
  const pending = await createExpense(ctx, { categoryKey: "ads", amount: "100", date: today, payee: "Meta", storeId: String(store?._id) });
  assert.equal(pending.storeId, String(store?._id));
  await createExpense(ctx, { categoryKey: "other", amount: "100", date: today, payee: "Misc" }); // not a store category
  await rejects(updateExpense(ctx, pending._id, { amount: "200", reason: "typo" }), /pending approval/i, "pending expenses are not editable");
  const profile = await getProfileFor(today);
  const posted = async (amountMinor: number, date = today) => {
    const id = `exp-${Math.random().toString(36).slice(2)}`;
    const entry = await post(ctx, { type: "expense_posted", date, expenseId: id, categoryKey: "ads", amountMinor, paidFrom: "bank", storeId: String(store?._id) }, profile);
    await db.collection("expenses").insertOne({ _id: id as never, orgId: ORG_ID, categoryKey: "ads", amountMinor, date, payee: "Meta", storeId: String(store?._id), recurring: false, paidFrom: "bank", receipts: [], status: "posted", source: "manual", requesterId: "u", requesterName: "u", journalEntryId: entry?._id, createdAt: new Date(), updatedAt: new Date() });
    return { id, entryId: String(entry?._id) };
  };
  const e1 = await posted(100_000);
  await rejects(updateExpense(ctx, e1.id, { amount: "1500", reason: " " }), /reason/i, "edit needs a reason");
  await updateExpense(ctx, e1.id, { amount: "1500", reason: "typo" });
  const edited = await db.collection("expenses").findOne({ _id: e1.id as never });
  assert.equal(edited?.amountMinor, 150_000);
  assert.notEqual(String(edited?.journalEntryId), e1.entryId, "re-posted as a new entry");
  assert.ok(await db.collection("journal_entries").findOne({ orgId: ORG_ID, reversalOf: e1.entryId }), "old entry reversed");
  await voidExpense(ctx, e1.id, "duplicate");
  assert.equal((await db.collection("expenses").findOne({ _id: e1.id as never }))?.status, "voided");
  await rejects(voidExpense(ctx, e1.id, "again"), /already/i, "void twice");
  const old = await posted(5_000, "2026-10-10");
  await db.collection("periods").updateOne({ orgId: ORG_ID, periodId: "2026-10" }, { $set: { status: "closed" } }, { upsert: true });
  await rejects(updateExpense(ctx, old.id, { amount: "1", reason: "x" }), /not open/i, "closed period edit");
  await rejects(voidExpense(ctx, old.id, "x"), /not open/i, "closed period void");

  console.log("manual-orders-check: all assertions passed");
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { try { if (process.env.MONGODB_DB === "delta_finance_check") await (await getDb()).dropDatabase(); } finally { await closeDb(); } });
