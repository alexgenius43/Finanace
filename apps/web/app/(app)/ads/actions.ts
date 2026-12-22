"use server";

import { addManualAdSpend, assignCampaign, BusinessError, createAdAccount, deleteAdAccount, overrideAdSpend, renameAdAccount, payCardBill, reassignAdSpend } from "@delta/db";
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

export async function deleteSpendBulk(_: ActionState, fd: FormData) {
  return act("journal:adjust", async (ctx) => {
    const ids = [...new Set(fd.getAll("ids").map(String).filter(Boolean))];
    if (!ids.length) throw new BusinessError("Tick at least one row");
    let done = 0;
    const failed: string[] = [];
    for (const id of ids) {
      try {
        await overrideAdSpend(ctx, id, { remove: true, note: str(fd, "note") });
        done++;
      } catch (e) {
        failed.push((e as Error).message);
      }
    }
    if (!done) throw new BusinessError(`Nothing deleted. ${failed[0]}`);
    return `${done} row${done === 1 ? "" : "s"} deleted; ledger reversed${failed.length ? `. ${failed.length} skipped: ${[...new Set(failed)].join("; ")}` : ""}`;
  }, ["/ads", "/dashboard"]);
}

export async function addSpend(_: ActionState, fd: FormData) {
  return act("journal:adjust", async (ctx) => {
    try {
      await addManualAdSpend(ctx, { date: str(fd, "date"), amountMinor: parsePKR(str(fd, "amount")), adAccountId: str(fd, "adAccountId") || undefined, storeName: str(fd, "storeName"), confirmNewStore: fd.get("confirmNewStore") === "on", label: str(fd, "label") || undefined, note: str(fd, "note") });
    } catch (e) {
      const m = /^NEW_STORE: (.+)$/.exec((e as Error).message);
      if (m) throw new BusinessError(`There is no store called "${m[1]}" yet. Tick "Create this store" to add it, or pick an existing name.`);
      throw e;
    }
    return "Spend added and posted to the ledger";
  }, ["/ads", "/dashboard"]);
}

export async function addAccount(_: ActionState, fd: FormData) {
  return act("integrations:manage", async (ctx) => {
    await createAdAccount(ctx, { label: str(fd, "label"), externalId: str(fd, "externalId"), syncFromMeta: fd.get("syncFromMeta") === "on" });
    return "Ad account added";
  }, ["/ads", "/integrations"]);
}

export async function moveSpend(_: ActionState, fd: FormData) {
  return act("journal:adjust", async (ctx) => {
    try {
      await reassignAdSpend(ctx, str(fd, "id"), { adAccountId: str(fd, "adAccountId") || undefined, storeName: str(fd, "storeName") || undefined, confirmNewStore: fd.get("confirmNewStore") === "on", note: str(fd, "note") });
    } catch (e) {
      const m = /^NEW_STORE: (.+)$/.exec((e as Error).message);
      if (m) throw new BusinessError(`There is no store called "${m[1]}" yet. Tick "New" to create it, or pick an existing name.`);
      throw e;
    }
    return "Spend moved; ledger re-posted";
  }, ["/ads", "/dashboard"]);
}

export async function renameAccount(_: ActionState, fd: FormData) {
  return act("integrations:manage", async (ctx) => {
    await renameAdAccount(ctx, str(fd, "id"), str(fd, "label"));
    return "Renamed";
  }, ["/ads", "/integrations"]);
}

export async function removeAccount(_: ActionState, fd: FormData) {
  return act("integrations:manage", async (ctx) => {
    await deleteAdAccount(ctx, str(fd, "id"));
    return "Ad account deleted";
  }, ["/ads", "/integrations"]);
}
