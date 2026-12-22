"use server";

import { createChannel, renameChannel } from "@delta/db";
import { act, str } from "@/lib/action";

const PATHS = ["/configuration/channels", "/orders", "/expenses", "/ads", "/dashboard"];

export async function addChannel(_: unknown, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    await createChannel(ctx, str(fd, "name"));
    return "Channel added";
  }, PATHS);
}

export async function renameChannelAction(_: unknown, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    await renameChannel(ctx, str(fd, "id"), str(fd, "name"));
    return "Renamed";
  }, PATHS);
}
