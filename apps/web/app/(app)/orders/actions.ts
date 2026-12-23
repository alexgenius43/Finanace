"use server";

import { BusinessError, bookManualOrder, cancelManualOrder, createManualOrder, deleteOrder, updateManualOrder, type ManualOrderInput } from "@delta/db";
import { parsePKR } from "@delta/core";
import { redirect } from "next/navigation";
import { act, str, type ActionState } from "@/lib/action";

function parseOrder(fd: FormData): ManualOrderInput {
  const skus = fd.getAll("sku").map(String);
  const titles = fd.getAll("title").map(String);
  const qtys = fd.getAll("qty").map(String);
  const prices = fd.getAll("price").map(String);
  const items = titles.map((t, i) => ({ sku: skus[i]?.trim() || undefined, title: t.trim(), quantity: Number(qtys[i]), priceMinor: parsePKR(prices[i] || "0") }));
  // A fully empty trailing row is the "+ add item" spare, not an item.
  const used = items.filter((it, i) => it.title || it.sku || (prices[i] ?? "").trim());
  if (items.some((it, i) => used.includes(it) && !(prices[i] ?? "").trim())) throw new BusinessError("Enter a price for every item (0 if it is free)");
  const cod = str(fd, "cod");
  return {
    storeName: str(fd, "storeName"),
    confirmNewStore: fd.get("confirmNewStore") === "on",
    customer: { name: str(fd, "name"), phone: str(fd, "phone"), address: str(fd, "address"), city: str(fd, "city") },
    items: used,
    codMinor: cod ? parsePKR(cod) : undefined,
    note: str(fd, "note") || undefined,
  };
}

/** Turns the service's NEW_STORE signal into something the form can act on. */
async function guardNewStore<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const m = /^NEW_STORE: (.+)$/.exec((e as Error).message);
    if (m) throw new BusinessError(`There is no store or channel called "${m[1]}" yet. Tick "Create this channel" to add it, or pick an existing name from the list.`);
    throw e;
  }
}

export async function saveOrder(_: ActionState, fd: FormData): Promise<ActionState> {
  let target = "";
  const r = await act("shipments:manage", async (ctx) => {
    const input = parseOrder(fd);
    const id = str(fd, "id");
    if (id) {
      await guardNewStore(() => updateManualOrder(ctx, id, input));
      target = `/orders/${id}`;
      return "Order updated";
    }
    const o = await guardNewStore(() => createManualOrder(ctx, input));
    target = str(fd, "after") === "book" ? `/orders/${o.orderId}/book` : `/orders/${o.orderId}`;
    return `Order ${o.name} saved`;
  }, ["/orders"]);
  if (r?.ok && target) redirect(target);
  return r;
}

export async function cancelOrder(_: ActionState, fd: FormData): Promise<ActionState> {
  return act("shipments:manage", async (ctx) => {
    await cancelManualOrder(ctx, str(fd, "id"), str(fd, "reason"));
    return "Order cancelled";
  }, ["/orders", `/orders/${str(fd, "id")}`]);
}

export async function bookOrder(_: ActionState, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  let target = "";
  const r = await act("shipments:manage", async (ctx) => {
    const out = await bookManualOrder(ctx, id, {
      productTypeId: Number(str(fd, "productTypeId")),
      shippingModeId: Number(str(fd, "shippingModeId")),
      pickupAddressId: Number(str(fd, "pickupAddressId")),
      weightKg: Number(str(fd, "weight")),
      email: str(fd, "email") || undefined,
      instructions: str(fd, "instructions") || undefined,
      openShipment: fd.get("openShipment") === "on",
    });
    if (!out.ok) throw new Error(out.error);
    target = str(fd, "after") === "print" ? `/api/shipments/${out.cn}/label` : `/orders/${id}`;
    return out.linked === false ? `Booked — CN ${out.cn}. The order could not be linked automatically; link it from Shipments.` : `Booked — CN ${out.cn}`;
  }, ["/orders", `/orders/${id}`, "/shipments"]);
  if (r?.ok && target) redirect(target);
  return r;
}

export async function removeOrder(_: ActionState, fd: FormData): Promise<ActionState> {
  const r = await act("shipments:manage", async (ctx) => {
    const d = await deleteOrder(ctx, str(fd, "id"), str(fd, "reason"));
    return `Order ${d.name} deleted${d.unlinked ? `; its shipment is back in the matching queue` : ""}`;
  }, ["/orders", "/shipments", "/shipments/matching"]);
  if (r?.ok && fd.get("back") === "1") redirect("/orders");
  return r;
}
