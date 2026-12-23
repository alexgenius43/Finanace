"use server";

import { addCnsVerified, assignShipmentStore, cancelShipments, deleteShipments, linkShipment, runMatching, stageCsvImport, unlinkShipment, upsertShipment } from "@delta/db";
import { parsePKR } from "@delta/core";
import { redirect } from "next/navigation";
import { act, str, type ActionState } from "@/lib/action";

export async function pasteCns(_: ActionState, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    const r = await addCnsVerified(ctx, str(fd, "courierId"), str(fd, "cns"));
    if (!r.added && r.rejected.length) throw new Error(`Nothing added. Not accepted: ${r.rejected.join("; ")}`);
    const rej = r.rejected.length ? `. Not accepted: ${r.rejected.join("; ")}` : "";
    return `${r.added} CN${r.added === 1 ? "" : "s"} added${r.verified ? " with live status from the courier" : " and queued for tracking"}${rej}`;
  }, ["/shipments"]);
}

export async function addOne(_: ActionState, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    const courierId = str(fd, "courierId");
    const cn = str(fd, "cn");
    const r = await addCnsVerified(ctx, courierId, cn);
    if (!r.added) throw new Error(`Not added: ${r.rejected.join("; ") || "invalid CN"}`);
    const orderRef = str(fd, "orderRef");
    const cod = str(fd, "cod");
    // An order ref or COD typed by hand overrides what the courier reported.
    if (orderRef || cod) await upsertShipment(ctx, courierId, { cn, orderRef: orderRef || null, codMinor: cod ? parsePKR(cod) : undefined, providerStatus: "", events: [] }, "manual");
    await runMatching(ctx);
    return "Shipment added";
  }, ["/shipments"]);
}

export async function uploadBookings(_: ActionState, fd: FormData): Promise<ActionState> {
  const file = fd.get("file") as File | null;
  let jobId = "";
  const r = await act("import:upload", async (ctx) => {
    if (!file || !file.size) throw new Error("Choose a CSV file");
    if (!/\.csv$/i.test(file.name)) throw new Error("CSV only in v1 — export XLSX from the portal as CSV");
    jobId = await stageCsvImport(ctx, { courierId: str(fd, "courierId"), kind: "booking", fileName: file.name, text: await file.text() });
  });
  if (r?.ok) redirect(`/imports/${jobId}`);
  return r;
}

export async function link(_: ActionState, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    await linkShipment(ctx, str(fd, "shipmentId"), str(fd, "orderId"));
    return "Linked";
  }, ["/shipments/matching", "/shipments"]);
}

export async function unlink(_: ActionState, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    await unlinkShipment(ctx, str(fd, "shipmentId"));
    return "Unlinked";
  }, ["/shipments/matching"]);
}

export async function rematch(_: ActionState) {
  return act("shipments:manage", async (ctx) => {
    const r = await runMatching(ctx);
    return `${r.matched} matched, ${r.queued} still need review`;
  }, ["/shipments/matching"]);
}

export async function cancelCns(_: ActionState, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    const cns = str(fd, "cns").split(/[\s,;]+/).filter(Boolean);
    return `${await cancelShipments(ctx, cns, str(fd, "reason"))} shipments marked cancelled`;
  }, ["/shipments", "/cod", "/dashboard"]);
}

export async function assignStoreBulk(_: ActionState, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    const ids = fd.getAll("ids").map(String).filter(Boolean);
    if (!ids.length) throw new Error("Tick at least one shipment");
    const n = await assignShipmentStore(ctx, ids, str(fd, "storeId"));
    return `${n} shipment${n === 1 ? "" : "s"} updated`;
  }, ["/shipments", "/dashboard"]);
}

const deletedMsg = (r: { deleted: number; reversed: number }) =>
  `${r.deleted} shipment${r.deleted === 1 ? "" : "s"} deleted${r.reversed ? `; ${r.reversed} ledger entr${r.reversed === 1 ? "y" : "ies"} reversed` : ""}`;

export async function deleteShipment(_: ActionState, fd: FormData) {
  return act("shipments:manage", async (ctx) => deletedMsg(await deleteShipments(ctx, [str(fd, "id")], str(fd, "reason"))), ["/shipments", "/orders", "/cod", "/dashboard", "/journal"]);
}

export async function deleteShipmentsBulk(_: ActionState, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    const ids = fd.getAll("ids").map(String).filter(Boolean);
    if (!ids.length) throw new Error("Tick at least one shipment");
    return deletedMsg(await deleteShipments(ctx, ids, str(fd, "reason")));
  }, ["/shipments", "/orders", "/cod", "/dashboard", "/journal"]);
}
