import { karachiDate } from "@delta/core";
import { getDb } from "../client";
import { audit, BusinessError, requirePerm, type Ctx } from "../context";
import { reverseEntry, type JournalEntryDoc } from "../journal";
import type { ShipmentDoc } from "./couriers";

/**
 * Deleting shipments and orders. The ledger is never edited: entries that posted for a shipment are reversed
 * (dated today), then the records go. Every delete is audited with a copy of what was removed.
 */

/** Entries that still count for a shipment: posted against it and not yet reversed. */
async function liveEntriesFor(orgId: string, shipmentId: string) {
  const db = await getDb();
  const ids = (await db.collection("journal_lines").distinct("entryId", { orgId, refType: "shipment", refId: shipmentId })) as string[];
  if (!ids.length) return [];
  const entries = await db.collection<JournalEntryDoc>("journal_entries").find({ orgId, _id: { $in: ids }, reversalOf: { $exists: false } }).toArray();
  const reversed = new Set((await db.collection("journal_entries").distinct("reversalOf", { orgId, reversalOf: { $in: ids } })).map(String));
  return entries.filter((e) => !reversed.has(e._id));
}

/** A delete leaves this record so courier API sync and webhooks do not bring the CN straight back. Adding it by hand again clears it. */
export async function isShipmentDeleted(orgId: string, courierId: string, cn: string) {
  return !!(await (await getDb()).collection("deleted_shipments").findOne({ orgId, courierId, cn }));
}
export async function clearShipmentDeleted(orgId: string, courierId: string, cn: string) {
  await (await getDb()).collection("deleted_shipments").deleteOne({ orgId, courierId, cn });
}

export async function deleteShipments(ctx: Ctx, ids: string[], reason = ""): Promise<{ deleted: number; reversed: number }> {
  requirePerm(ctx, "shipments:manage");
  const db = await getDb();
  const col = db.collection<ShipmentDoc>("shipments");
  const shipments = await col.find({ orgId: ctx.orgId, _id: { $in: [...new Set(ids)] } }).toArray();
  if (!shipments.length) throw new BusinessError("Shipment not found");

  // Check everything first, so a refusal never leaves half the selection deleted.
  const plan: { sh: ShipmentDoc; entries: JournalEntryDoc[] }[] = [];
  for (const sh of shipments) {
    const entries = await liveEntriesFor(ctx.orgId, sh._id);
    for (const e of entries) {
      const others = e.lines.filter((l) => l.refType === "shipment" && l.refId && l.refId !== sh._id && !shipments.some((x) => x._id === l.refId));
      if (others.length) throw new BusinessError(`CN ${sh.cn} was settled together with other CNs (${e.memo}). Delete all CNs of that settlement together, or leave it.`);
    }
    if (entries.length) requirePerm(ctx, "journal:adjust");
    plan.push({ sh, entries });
  }

  const today = karachiDate();
  const memoReason = reason.trim() ? `: ${reason.trim()}` : "";
  const done = new Set<string>();
  let reversed = 0;
  for (const { sh, entries } of plan) {
    for (const e of entries) {
      if (done.has(e._id)) continue;
      await reverseEntry(ctx, e._id, today, `Shipment ${sh.cn} deleted${memoReason}`);
      done.add(e._id);
      reversed++;
    }
    if (sh.settlementId) {
      await db.collection("cod_settlement_lines").deleteMany({ orgId: ctx.orgId, settlementId: sh.settlementId, shipmentId: sh._id });
      if (!(await db.collection("cod_settlement_lines").countDocuments({ orgId: ctx.orgId, settlementId: sh.settlementId }))) {
        await db.collection("cod_settlements").deleteOne({ orgId: ctx.orgId, _id: sh.settlementId as never });
      }
    }
    if (sh.orderId) {
      await db.collection("orders").deleteOne({ orgId: ctx.orgId, _id: sh.orderId as never, source: "courier" });
      await db.collection("orders").updateOne({ orgId: ctx.orgId, _id: sh.orderId as never, shipmentId: sh._id }, { $set: { shipmentId: null, updatedAt: new Date() } });
    }
    await db.collection("shipment_events").deleteMany({ orgId: ctx.orgId, shipmentId: sh._id });
    await col.deleteOne({ _id: sh._id });
    await db.collection("deleted_shipments").updateOne(
      { orgId: ctx.orgId, courierId: sh.courierId, cn: sh.cn },
      { $set: { orgId: ctx.orgId, courierId: sh.courierId, cn: sh.cn, deletedAt: new Date(), deletedBy: ctx.userId } },
      { upsert: true },
    );
    await audit(ctx, "shipment.delete", "shipment", sh._id, sh, { reason: reason.trim() || null, reversedEntries: entries.map((e) => e._id) });
  }
  return { deleted: plan.length, reversed };
}

/** Removes the order. A linked shipment stays and goes back to the matching queue (no new order is made for it). */
export async function deleteOrder(ctx: Ctx, orderId: string, reason = "") {
  requirePerm(ctx, "shipments:manage");
  const db = await getDb();
  const o = await db.collection("orders").findOne({ orgId: ctx.orgId, _id: orderId as never });
  if (!o) throw new BusinessError("Order not found");
  if (await db.collection("order_refunds").countDocuments({ orgId: ctx.orgId, orderId: o._id })) throw new BusinessError("This order has refunds recorded; it cannot be deleted");
  const ships = await db.collection<ShipmentDoc>("shipments").find({ orgId: ctx.orgId, orderId }).toArray();
  for (const sh of ships) {
    await db.collection("shipments").updateOne({ _id: sh._id as never }, { $set: { orderId: null, matchStrategy: "manual_queue", matchConfidence: 0, matchCandidates: [], autoOrderSuppressed: true, updatedAt: new Date() } });
  }
  await db.collection("orders").deleteOne({ _id: o._id });
  await audit(ctx, "order.delete", "order", orderId, o, { reason: reason.trim() || null, unlinkedShipments: ships.map((s) => s.cn) });
  return { name: String(o.name), unlinked: ships.length };
}
