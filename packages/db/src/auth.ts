import { createHmac, randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { getDb, ORG_ID } from "./client";
import type { Ctx } from "./context";

export const PERMISSIONS = [
  "dashboard:view", "profit:view", "orders:view", "shipments:view", "pii:full",
  "expense:create", "expense:approve", "import:upload", "shipments:manage",
  "objection:raise", "objection:resolve", "approval:request",
  "config:propose", "config:approve", "tranche:propose", "tranche:approve", "tranche:release",
  "withdrawal:request", "withdrawal:approve", "withdrawal:pay",
  "period:close", "journal:adjust", "report:issue", "stock:manage", "integrations:manage",
  "users:manage", "audit:view", "alerts:view",
] as const;

/** Seed role matrix (editable in Users & Roles). */
export const SEED_ROLES: { key: string; label: string; permissions: string[] }[] = [
  { key: "owner", label: "Owner (Investor)", permissions: [...PERMISSIONS] },
  {
    key: "md",
    label: "Managing Director",
    permissions: ["dashboard:view", "profit:view", "orders:view", "shipments:view", "pii:full", "expense:create", "import:upload", "shipments:manage", "objection:raise", "approval:request", "config:propose", "config:approve", "tranche:propose", "tranche:approve", "withdrawal:request", "stock:manage", "audit:view", "alerts:view"],
  },
  {
    key: "finance_reviewer",
    label: "Finance Reviewer (CFO)",
    permissions: ["dashboard:view", "profit:view", "orders:view", "shipments:view", "import:upload", "shipments:manage", "period:close", "journal:adjust", "report:issue", "objection:resolve", "withdrawal:pay", "tranche:release", "stock:manage", "audit:view", "alerts:view", "config:propose"],
  },
  { key: "staff", label: "Staff", permissions: ["orders:view", "shipments:view"] },
  { key: "accountant", label: "Independent Accountant", permissions: ["dashboard:view", "profit:view", "orders:view", "shipments:view", "audit:view", "objection:raise", "objection:resolve"] },
];

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  const [, s, k] = stored.split("$");
  if (!s || !k) return false;
  const key = scryptSync(pw, Buffer.from(s, "base64"), 64, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(key, Buffer.from(k, "base64"));
}

// ---- Sessions (server-side) ----
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const tokenHash = (t: string) => createHash("sha256").update(t).digest("hex");

export async function createSession(userId: string, ip: string, ua: string): Promise<{ token: string; expiresAt: Date }> {
  const db = await getDb();
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.collection("sessions").insertOne({ _id: tokenHash(token) as never, userId, ip, ua, createdAt: new Date(), expiresAt });
  return { token, expiresAt };
}

export async function destroySession(token: string) {
  const db = await getDb();
  await db.collection("sessions").deleteOne({ _id: tokenHash(token) as never });
}

export interface SessionUser {
  _id: string;
  name: string;
  email: string;
  role: string;
  partnerId?: string;
  permissions: string[];
  expiresAt?: Date;
}

export async function resolveSession(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  const db = await getDb();
  // One round trip: session → active user → role (this runs on every page request).
  const [row] = await db.collection("sessions").aggregate<{ expiresAt: Date; u?: Record<string, any>; role?: Record<string, any> }>([
    { $match: { _id: tokenHash(token) } },
    { $limit: 1 },
    { $lookup: { from: "users", let: { uid: "$userId" }, pipeline: [{ $match: { $expr: { $eq: ["$_id", "$$uid"] }, orgId: ORG_ID, status: "active" } }, { $limit: 1 }], as: "u" } },
    { $unwind: { path: "$u", preserveNullAndEmptyArrays: true } },
    { $lookup: { from: "roles", let: { rk: "$u.role" }, pipeline: [{ $match: { $expr: { $eq: ["$key", "$$rk"] }, orgId: ORG_ID } }, { $limit: 1 }], as: "role" } },
    { $unwind: { path: "$role", preserveNullAndEmptyArrays: true } },
  ]).toArray();
  if (!row || row.expiresAt < new Date()) return null;
  const u = row.u;
  if (!u) return null;
  if (u.accessExpiresAt && u.accessExpiresAt < new Date()) return null; // time-limited accountant access
  const role = row.role;
  return {
    _id: String(u._id),
    name: u.name,
    email: u.email,
    role: u.role,
    partnerId: u.partnerId,
    permissions: [...(role?.permissions ?? []), ...(u.extraPermissions ?? [])],
  };
}

export function ctxFromUser(u: SessionUser, ip: string, requestId: string): Ctx {
  return { orgId: ORG_ID, userId: u._id, userName: u.name, role: u.role, ip, requestId, permissions: u.permissions };
}
