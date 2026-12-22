"use server";

import { addManualAdSpend, assignCampaign, BusinessError, overrideAdSpend, payCardBill } from "@delta/db";
import { parsePKR } from "@delta/core";
import { act, str, type ActionState } from "@/lib/action";

export async function assign(_: ActionState, fd: FormData) {
  const [division, storeId] = str(fd, "target").split(":");
  return act("integrations:manage", async (ctx) => {
    await assignCampaign(ctx, str(fd, "adAccountId"), str(fd, "campaignId"), division === "local-ecom" ? "local-ecom" : "other", storeId);
    return "Campaign assigned; spend re-posted";
  }, ["/ads"]);
}

export async function payCard(_: ActionState, fd: FormData) {
  return act("withdrawal:pay", async (ctx) => {
    await payCardBill(ctx, parsePKR(str(fd, "amount")), str(fd, "date"), str(fd, "ref"));
    return "Card payment recorded";
  }, ["/ads"]);
}

export async function editSpend(_: ActionState, fd: FormData) {
  return act("journal:adjust", async (ctx) => {
    await overrideAdSpend(ctx, str(fd, "id"), { amountMinor: parsePKR(str(fd, "amount")), note: str(fd, "note") });
    return "Spend updated; ledger re-posted";
  }, ["/ads", "/dashboard"]);
}

export async function deleteSpend(_: ActionState, fd: FormData) {
  return act("journal:adjust", async (ctx) => {
    await overrideAdSpend(ctx, str(fd, "id"), { remove: true, note: str(fd, "note") });
    return "Row deleted; ledger reversed";
  }, ["/ads", "/dashboard"]);
}

export async function addSpend(_: ActionState, fd: FormData) {
  return act("journal:adjust", async (ctx) => {
    try {
      await addManualAdSpend(ctx, { date: str(fd, "date"), amountMinor: parsePKR(str(fd, "amount")), storeName: str(fd, "storeName"), confirmNewStore: fd.get("confirmNewStore") === "on", label: str(fd, "label") || undefined, note: str(fd, "note") });
    } catch (e) {
      const m = /^NEW_STORE: (.+)$/.exec((e as Error).message);
      if (m) throw new BusinessError(`There is no store called "${m[1]}" yet. Tick "Create this store" to add it, or pick an existing name.`);
      throw e;
    }
    return "Spend added and posted to the ledger";
  }, ["/ads", "/dashboard"]);
}
