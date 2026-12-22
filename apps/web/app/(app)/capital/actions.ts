"use server";

import { cancelTranche, proposeTranche, releaseTranche } from "@delta/db";
import { act, str, type ActionState } from "@/lib/action";

export async function propose(_: ActionState, fd: FormData) {
  return act("tranche:propose", async (ctx) => {
    await proposeTranche(ctx, { amount: str(fd, "amount"), purpose: str(fd, "purpose"), plannedDate: str(fd, "plannedDate") });
    return "Tranche proposed; approve it to release";
  }, ["/capital", "/approvals"]);
}

export async function release(_: ActionState, fd: FormData) {
  return act("tranche:release", async (ctx) => {
    await releaseTranche(ctx, str(fd, "id"), str(fd, "bankRef"));
    return "Released and posted to the capital account";
  }, ["/capital", "/dashboard"]);
}

export async function cancel(_: ActionState, fd: FormData) {
  return act("tranche:propose", async (ctx) => {
    await cancelTranche(ctx, str(fd, "id"), str(fd, "reason"));
    return "Tranche cancelled";
  }, ["/capital", "/approvals"]);
}
