"use server";

import { createExpense, findOrCreateManualStore, updateExpense, voidExpense } from "@delta/db";
import { act, str, type ActionState } from "@/lib/action";
import { localStore } from "@/lib/files";

export async function addExpense(_: ActionState, fd: FormData) {
  return act("expense:create", async (ctx) => {
    const receipts = [];
    for (const f of fd.getAll("receipts") as File[]) {
      if (!f || !f.size) continue;
      const r = await localStore.put(f.name, Buffer.from(await f.arrayBuffer()), f.type);
      receipts.push({ name: f.name, ...r });
    }
    // A channel typed here is created (or matched by name) so it can be picked everywhere afterwards.
    const newChannel = str(fd, "newChannel");
    const storeId = newChannel ? (await findOrCreateManualStore(ctx, newChannel, { confirmNew: true, perm: "expense:create" })).storeId : str(fd, "storeId");
    const e = await createExpense(
      ctx,
      { categoryKey: str(fd, "categoryKey"), amount: str(fd, "amount"), date: str(fd, "date"), payee: str(fd, "payee"), storeId: storeId || undefined, memo: str(fd, "memo") || undefined, recurring: fd.get("recurring") === "on" },
      { paidFrom: (str(fd, "paidFrom") || "bank") as "bank", receipts },
    );
    return e.status === "posted" ? "Expense posted" : "Expense submitted for approval";
  }, ["/expenses", "/approvals"]);
}

export async function editExpense(_: ActionState, fd: FormData) {
  return act("journal:adjust", async (ctx) => {
    await updateExpense(ctx, str(fd, "id"), { amount: str(fd, "amount") || undefined, payee: str(fd, "payee") || undefined, date: str(fd, "date") || undefined, storeId: fd.has("storeId") ? str(fd, "storeId") : undefined, reason: str(fd, "reason") });
    return "Expense updated; the old posting was reversed and the new one posted";
  }, ["/expenses", "/dashboard", "/journal"]);
}

export async function voidExpenseAction(_: ActionState, fd: FormData) {
  return act("journal:adjust", async (ctx) => {
    await voidExpense(ctx, str(fd, "id"), str(fd, "reason"));
    return "Expense voided; the posting was reversed";
  }, ["/expenses", "/dashboard", "/journal"]);
}
