/**
 * One-off cleanup: remove the mock Shopify orders and disable the mock Shopify integrations.
 * Refuses to run if any Shopify integration is live, or if refund journal entries exist (those need a manual reversal).
 * Shipments are kept; their order link is cleared so they show as unmatched again.
 *   pnpm --filter @delta/db exec tsx --env-file-if-exists=../../.env scripts/clear-shopify-mock.ts
 */
import { closeDb, getDb, ORG_ID } from "../src";

async function main() {
  const db = await getDb();
  const integ = db.collection("integrations");
  const shopify = await integ.find({ orgId: ORG_ID, type: "shopify" }).toArray();
  console.log("[cleanup] shopify integrations:", shopify.map((i) => `${i._id}:${i.mode}:${i.enabled ? "on" : "off"}`).join(", ") || "none");
  const live = shopify.filter((i) => i.mode === "live");
  if (live.length) throw new Error(`Refusing: live Shopify integration(s) present: ${live.map((i) => i._id).join(", ")}`);
  const refundEntries = await db.collection("journal_entries").countDocuments({ orgId: ORG_ID, type: "order_refund" });
  if (refundEntries) throw new Error(`Refusing: ${refundEntries} order_refund journal entries exist`);

  const before = { orders: await db.collection("orders").countDocuments({ orgId: ORG_ID }), refunds: await db.collection("order_refunds").countDocuments({ orgId: ORG_ID }), linked: await db.collection("shipments").countDocuments({ orgId: ORG_ID, orderId: { $ne: null } }) };
  console.log("[cleanup] before:", JSON.stringify(before));

  const unlinked = await db.collection("shipments").updateMany({ orgId: ORG_ID, orderId: { $ne: null } }, { $set: { orderId: null, matchStrategy: null, matchConfidence: 0, matchCandidates: [] } });
  const refunds = await db.collection("order_refunds").deleteMany({ orgId: ORG_ID });
  const orders = await db.collection("orders").deleteMany({ orgId: ORG_ID });
  const off = await integ.updateMany({ orgId: ORG_ID, type: "shopify" }, { $set: { enabled: false, cursor: null } });
  console.log("[cleanup] done:", JSON.stringify({ shipmentsUnlinked: unlinked.modifiedCount, refundsDeleted: refunds.deletedCount, ordersDeleted: orders.deletedCount, integrationsDisabled: off.modifiedCount }));
}

main().catch((e) => { console.error("[cleanup] FAILED:", (e as Error).message); process.exitCode = 1; }).finally(() => closeDb());
