/**
 * Behaviour check: every synced shipment ends up on the Orders page, and a late Shopify order replaces the courier-made one.
 * Runs against a SCRATCH database (dropped at the start):
 *   MONGODB_DB=delta_finance_check pnpm exec tsx --env-file=<path to .env> scripts/courier-orders-check.ts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeDb, getDb, ORG_ID, systemCtx } from "../src";
import { runMatching, unlinkShipment, upsertShipment } from "../src/services/couriers";
import { upsertOrder } from "../src/services/sync";

async function main() {
  assert.equal(process.env.MONGODB_DB, "delta_finance_check", "refusing to run outside the scratch database");
  const db = await getDb();
  await db.dropDatabase();
  execFileSync("pnpm", ["exec", "tsx", "scripts/seed.ts"], { stdio: "ignore", env: process.env });
  const ctx = systemCtx("check");
  const orders = db.collection("orders");
  const ships = db.collection("shipments");
  const now = new Date().toISOString();
  const shopify = (name: string, cn: string, phone = "03001112222") => upsertOrder(ORG_ID, "store-wear", {
    externalId: `gid-${name}`, name, createdAt: now, updatedAt: now, financialStatus: "pending", paymentMethod: "cod",
    totalMinor: 250000, subtotalMinor: 250000, discountsMinor: 0, taxesMinor: 0, shippingMinor: 0,
    customer: { name: "Ali", phone, city: "Lahore" }, lineItems: [{ sku: "X1", title: "Shirt", quantity: 1, priceMinor: 250000 }], trackingNumbers: cn ? [cn] : [], refunds: [],
  });
  const snap = (cn: string, ref: string | null, phone: string) => ({ cn, orderRef: ref, codMinor: 250000, consignee: { name: "Sara", phone, city: "Karachi" }, bookedAt: now, providerStatus: "", events: [] });

  // 1. A shipment that matches nothing gets its own order, linked to it.
  const a = await upsertShipment(ctx, "courier-leopards", snap("LE1000001", "WA-77", "03214445555"), "api");
  let r = await runMatching(ctx);
  assert.equal(r.created, 1, "courier order created");
  const sa = await ships.findOne({ _id: a as never });
  const oa = await orders.findOne({ _id: sa!.orderId });
  assert.ok(oa, "shipment linked to an order");
  assert.equal(oa!.source, "courier");
  assert.equal(oa!.name, "WA-77");
  assert.equal(oa!.totalMinor, 250000);
  assert.deepEqual(oa!.trackingNumbers, ["LE1000001"]);
  assert.equal(sa!.matchStrategy, "courier_order");

  // 2. Running again creates nothing new.
  r = await runMatching(ctx);
  assert.equal(r.created, 0, "idempotent");
  assert.equal(await orders.countDocuments({ source: "courier" }), 1);

  // 3. The Shopify order turns up later with the CN: it takes the shipment, the courier order goes.
  await shopify("#5001", "LE1000001");
  r = await runMatching(ctx);
  assert.equal(r.replaced, 1, "replaced by the Shopify order");
  const sa2 = await ships.findOne({ _id: a as never });
  assert.equal((await orders.findOne({ _id: sa2!.orderId }))!.name, "#5001");
  assert.equal(await orders.countDocuments({ source: "courier" }), 0, "courier order removed");

  // 4. A shipment whose Shopify order already exists links straight to it, no courier order.
  await shopify("#5002", "");
  const b = await upsertShipment(ctx, "courier-leopards", snap("LE1000002", "5002", "03007778888"), "api");
  r = await runMatching(ctx);
  assert.equal(r.matched, 1);
  assert.equal(r.created, 0);
  assert.equal((await orders.findOne({ _id: (await ships.findOne({ _id: b as never }))!.orderId }))!.name, "#5002");

  // 5. Unlinking a courier-made order by hand drops it and keeps the shipment in the queue.
  const c = await upsertShipment(ctx, "courier-leopards", snap("LE1000003", null, "03111111111"), "api");
  await runMatching(ctx);
  const oc = (await ships.findOne({ _id: c as never }))!.orderId;
  assert.equal((await orders.findOne({ _id: oc }))!.name, "LE1000003", "named by CN when there is no ref");
  await unlinkShipment(ctx, c);
  assert.equal(await orders.countDocuments({ _id: oc }), 0, "dropped on unlink");
  r = await runMatching(ctx);
  assert.equal(r.created, 0, "not re-created after a manual unlink");
  assert.equal((await ships.findOne({ _id: c as never }))!.orderId, null);

  console.log("courier-orders-check: all passed");
  await db.dropDatabase();
  await closeDb();
}

main().catch(async (e) => {
  console.error(e);
  await closeDb().catch(() => {});
  process.exit(1);
});
