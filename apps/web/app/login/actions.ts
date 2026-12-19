"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { audit, createSession, getDb, ORG_ID, verifyPassword, newId } from "@delta/db";
import { clientIp, SESSION_COOKIE } from "@/lib/session";

type State = { ok: boolean; error?: string } | null;
const WINDOW_MS = 15 * 60_000;
const MAX_ATTEMPTS = 5;

/** Rate limit on auth: max 5 failed attempts per email+IP per 15 minutes. */
async function limited(key: string) {
  const db = await getDb();
  const n = await db.collection("login_attempts").countDocuments({ key, at: { $gt: new Date(Date.now() - WINDOW_MS) } });
  return n >= MAX_ATTEMPTS;
}

export async function login(_: State, fd: FormData): Promise<State> {
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const password = String(fd.get("password") ?? "");
  const ip = await clientIp();
  const key = `${email}|${ip}`;
  const db = await getDb();
  if (await limited(key)) return { ok: false, error: "Too many attempts. Try again in 15 minutes." };
  const u = await db.collection("users").findOne({ orgId: ORG_ID, email, status: "active" });
  const fail = async (error: string) => {
    await db.collection("login_attempts").insertOne({ _id: newId() as never, key, at: new Date() });
    return { ok: false, error };
  };
  if (!u || !verifyPassword(password, u.passwordHash)) return fail("Email or password is incorrect.");
  if (u.accessExpiresAt && u.accessExpiresAt < new Date()) return fail("Your access period has ended.");
  const ua = (await headers()).get("user-agent") ?? "";
  const s = await createSession(String(u._id), ip, ua);
  (await cookies()).set(SESSION_COOKIE, s.token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", expires: s.expiresAt, path: "/" });
  await audit({ orgId: ORG_ID, userId: String(u._id), userName: u.name, role: u.role, ip, requestId: newId(), permissions: [] }, "auth.login", "user", String(u._id), null, { ua });
  redirect("/dashboard");
}
