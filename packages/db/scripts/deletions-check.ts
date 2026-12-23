/**
 * Behaviour check for deleting shipments and orders, against a SCRATCH database (dropped at the start):
 *   MONGODB_DB=delta_finance_check pnpm exec tsx --env-file=<path to .env> scripts/deletions-check.ts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeDb, getDb, systemCtx, verifyJournalChain } from "../src";
import { recordSettlement, runMatching, upsertShipment } from "../src/services/couriers";
import { deleteOrder, deleteShipments } from "../src/services/deletions";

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
  execFileSync("pnpm", ["exec", "tsx", "scripts/seed.ts"], { stdio: "ignore", env: process.env });
  const ctx = systemCtx("check");
  const ships = db.collection("shipments");
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const add = async (cn: string, source: "api" | "paste" = "paste") => upsertShipment(ctx, "courier-trax", { cn, codMinor: 170000, consignee: { name: "A", phone: "0300" + cn.slice(-7), city: "Lahore" }, bookedAt: now, providerStatus: "", events: [] }, source);
  const delivered = async (id: string) => ships.updateOne({ _id: id as never }, { $set: { normalizedStatus: "delivered", storeId: "store-wear" } });
  const netFor = async (ids: string[]) => {
    const r = await db.collection("journal_lines").aggregate<{ dr: number; cr: number }>([{ $match: { refType: "shipment", refId: { $in: ids } } }, { $group: { _id: null, dr: { $sum: "$debitMinor" }, cr: { $sum: "$creditMinor" } } }]).toArray();
    return r[0] ? r[0].dr - r[0].cr : 0;
  };

  // 1. A settled shipment: its entries are reversed, settlement removed, courier-made order removed.
  const a = await add("TX1000001");
  await runMatching(ctx);
  const orderA = (await ships.findOne({ _id: a as never }))!.orderId;
  assert.ok(orderA, "auto order exists");
  await delivered(a);
  await recordSettlement(ctx, { courierId: "courier-trax", source: "api", reference: "S-1", date: today, lines: [{ cn: "TX1000001", codMinor: 170000, freightMinor: 17959, codFeeMinor: 0, returnFeeMinor: 0 }] });
  assert.notEqual(await netFor([a]), 0, "revenue posted");
  const bankBefore = await db.collection("journal_lines").countDocuments({ accountId: "bank" });
  const r = await deleteShipments(ctx, [a], "test parcel");
  assert.equal(r.deleted, 1);
  assert.ok(r.reversed >= 1, "entries reversed");
  assert.equal(await netFor([a]), 0, "shipment nets to zero in the ledger");
  const bank = await db.collection("journal_lines").aggregate<{ n: number }>([{ $match: { accountId: "bank" } }, { $group: { _id: null, n: { $sum: { $subtract: ["$debitMinor", "$creditMinor"] } } } }]).toArray();
  assert.equal(bank[0]?.n ?? 0, 0, "bank receipt reversed");
  assert.ok(await db.collection("journal_lines").countDocuments({ accountId: "bank" }) > bankBefore, "reversal appended, nothing edited");
  assert.equal(await ships.countDocuments({ _id: a as never }), 0, "shipment gone");
  assert.equal(await db.collection("cod_settlements").countDocuments({ reference: "S-1" }), 0, "settlement gone");
  assert.equal(await db.collection("orders").countDocuments({ _id: orderA }), 0, "auto order gone");
  assert.equal((await verifyJournalChain()).ok, true, "hash chain still verifies");

  // 2. Courier API sync does not bring it back; adding it by hand does.
  assert.equal(await add("TX1000001", "api"), "", "api intake skipped");
  assert.equal(await ships.countDocuments({ cn: "TX1000001" }), 0);
  assert.ok(await add("TX1000001", "paste"), "re-added by hand");
  assert.ok(await add("TX1000001", "api"), "api intake works again after a manual re-add");

  // 3. Two CNs settled together: one alone is refused, both together work.
  const b = await add("TX1000002");
  const c = await add("TX1000003");
  await delivered(b);
  await delivered(c);
  await recordSettlement(ctx, { courierId: "courier-trax", source: "api", reference: "S-2", date: today, lines: [{ cn: "TX1000002", codMinor: 170000, freightMinor: 0, codFeeMinor: 0, returnFeeMinor: 0 }, { cn: "TX1000003", codMinor: 170000, freightMinor: 0, codFeeMinor: 0, returnFeeMinor: 0 }] });
  await rejects(deleteShipments(ctx, [b]), /settled together/, "partial settlement refused");
  assert.equal(await ships.countDocuments({ _id: b as never }), 1, "nothing deleted on refusal");
  const r2 = await deleteShipments(ctx, [b, c]);
  assert.equal(r2.deleted, 2);
  assert.equal(await netFor([b, c]), 0);

  // 4. Deleting an order: its shipment stays, back in the queue, and no new order is made for it.
  const d = await add("TX1000004");
  await runMatching(ctx);
  const orderD = (await ships.findOne({ _id: d as never }))!.orderId as string;
  await deleteOrder(ctx, orderD, "duplicate");
  const sd = await ships.findOne({ _id: d as never });
  assert.equal(sd!.orderId, null);
  assert.equal((await runMatching(ctx)).created, 0, "not re-created");
  assert.equal(await db.collection("orders").countDocuments({ _id: orderD as never }), 0);

  console.log("deletions-check: all passed");
  await db.dropDatabase();
  await closeDb();
}

main().catch(async (e) => {
  console.error(e);
  await closeDb().catch(() => {});
  process.exit(1);
});
