import { addDays, karachiDate, periodBounds } from "@delta/core";
import {
  courierAdapter, decryptJson, encryptJson, LeopardsAdapter, metaAdapter, shopifyAdapter, TcsAdapter, TraxAdapter,
  type AdInsightRow, type ShopifyOrderIn,
} from "@delta/integrations";
import { getDb } from "../client";
import { audit, BusinessError, newId, requirePerm, systemCtx, type Ctx } from "../context";
import { post, reverseEntry } from "../journal";
import { addCnsByPaste, applyTracking, recordSettlement, runMatching, shipmentsToPoll, upsertShipment, type ShipmentDoc } from "./couriers";
import { getCurrentProfile, getProfileFor } from "./profile";
import { findOrCreateManualStore } from "./manual-orders";

export interface IntegrationDoc {
  _id: string;
  orgId: string;
  type: "shopify" | "courier" | "meta";
  provider: string;
  label: string;
  refId: string; // storeId | courierId | adAccountId
  mode: "mock" | "live";
  credentialsEnc?: string | null;
  enabled: boolean;
  settings: { pollHours?: number; restateDays?: number; apiVersion?: string };
  cursor?: string | null;
  lastSuccessAt?: Date | null;
  lastErrorAt?: Date | null;
  lastError?: string | null;
  errorCount: number;
  tokenExpiresAt?: Date | null;
}

const icol = async () => (await getDb()).collection<IntegrationDoc>("integrations");

function creds(i: IntegrationDoc): Record<string, string> | undefined {
  return i.credentialsEnc ? decryptJson(i.credentialsEnc) : undefined;
}

export async function saveCredentials(ctx: Ctx, integrationId: string, values: Record<string, string>, mode: "mock" | "live") {
  requirePerm(ctx, "integrations:manage");
  const clean = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, v.trim()]));
  for (const [k, v] of Object.entries(clean))
    if (/[\r\n]/.test(v) || (/key|token|secret/i.test(k) && /\s/.test(v))) throw new BusinessError(`"${k}" contains spaces or line breaks — paste only the value, not the label`);
  const existing = await (await icol()).findOne({ _id: integrationId, orgId: ctx.orgId });
  if (!existing) throw new BusinessError("Integration not found");
  const merged = { ...(existing.credentialsEnc ? decryptJson(existing.credentialsEnc) : {}), ...clean };
  const set: Partial<IntegrationDoc> = { mode };
  if (Object.keys(clean).length) set.credentialsEnc = encryptJson(merged);
  if (mode === "live" && !Object.keys(merged).length) throw new BusinessError("Enter credentials before switching to live");
  await (await icol()).updateOne({ _id: integrationId, orgId: ctx.orgId }, { $set: set });
  await audit(ctx, "integration.credentials", "integration", integrationId, null, { mode, fields: Object.keys(clean) });
}

export async function setIntegrationEnabled(ctx: Ctx, id: string, enabled: boolean) {
  requirePerm(ctx, "integrations:manage");
  await (await icol()).updateOne({ _id: id, orgId: ctx.orgId }, { $set: { enabled } });
  await audit(ctx, "integration.enable", "integration", id, null, { enabled });
}

export async function testConnection(ctx: Ctx, id: string) {
  requirePerm(ctx, "integrations:manage");
  const i = await (await icol()).findOne({ _id: id, orgId: ctx.orgId });
  if (!i) throw new BusinessError("Integration not found");
  const a = i.type === "shopify" ? shopifyAdapter(i.refId, i.mode, creds(i)) : i.type === "meta" ? metaAdapter(i.mode, creds(i)) : courierAdapter(i.provider as "leopards", i.mode, creds(i));
  return a.testConnection();
}

/** Queue a job for the worker (resync range etc.). The web app never runs long syncs in a request. */
export async function enqueueJob(ctx: Ctx, type: string, params: Record<string, unknown>) {
  const db = await getDb();
  const job = { _id: newId(), orgId: ctx.orgId, type, params, status: "queued", createdAt: new Date(), createdBy: ctx.userId, attempts: 0 };
  await db.collection("jobs").insertOne(job as never);
  await audit(ctx, "job.enqueue", "job", job._id, null, { type, params });
  return job._id;
}

async function recordRun<T>(i: IntegrationDoc, kind: string, fn: () => Promise<T>): Promise<T> {
  const db = await getDb();
  const runId = newId();
  const started = new Date();
  await db.collection("sync_runs").insertOne({ _id: runId as never, orgId: i.orgId, integrationId: i._id, kind, startedAt: started, status: "running" });
  try {
    const r = await fn();
    await db.collection("sync_runs").updateOne({ _id: runId as never }, { $set: { status: "ok", finishedAt: new Date(), durationMs: Date.now() - started.getTime(), result: r } });
    await (await icol()).updateOne({ _id: i._id }, { $set: { lastSuccessAt: new Date(), lastError: null, errorCount: 0 } });
    return r;
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    await db.collection("sync_runs").updateOne({ _id: runId as never }, { $set: { status: "error", finishedAt: new Date(), error: msg } });
    await (await icol()).updateOne({ _id: i._id }, { $set: { lastErrorAt: new Date(), lastError: msg }, $inc: { errorCount: 1 } });
    throw e;
  }
}

// ---------------- Shopify ----------------

export async function upsertOrder(orgId: string, storeId: string, o: ShopifyOrderIn) {
  const db = await getDb();
  const now = new Date();
  await db.collection("orders").updateOne(
    { orgId, storeId, externalId: o.externalId },
    {
      $setOnInsert: { _id: newId() as never, createdAtSys: now },
      $set: {
        name: o.name, createdAt: new Date(o.createdAt), updatedAtShop: new Date(o.updatedAt), cancelledAt: o.cancelledAt ? new Date(o.cancelledAt) : null,
        financialStatus: o.financialStatus, paymentMethod: o.paymentMethod, totalMinor: o.totalMinor, subtotalMinor: o.subtotalMinor, discountsMinor: o.discountsMinor,
        taxesMinor: o.taxesMinor, shippingMinor: o.shippingMinor,
        customer: { name: o.customer.name ?? null, phone: o.customer.phone ?? null, city: o.customer.city ?? null }, // minimal PII
        lineItems: o.lineItems, trackingNumbers: o.trackingNumbers, status: o.cancelledAt ? "cancelled" : "open", updatedAt: now,
      },
    },
    { upsert: true },
  );
  const order = await db.collection("orders").findOne({ orgId, storeId, externalId: o.externalId });
  for (const r of o.refunds) {
    const res = await db.collection("order_refunds").updateOne({ orgId, externalId: r.externalId }, { $setOnInsert: { _id: newId() as never, orgId, orderId: order!._id, storeId, externalId: r.externalId, amountMinor: r.amountMinor, date: karachiDate(new Date(r.createdAt)), createdAt: now } }, { upsert: true });
    if (res.upsertedCount) {
      const recognized = await db.collection<ShipmentDoc>("shipments").findOne({ orgId, orderId: String(order!._id), revenueRecognized: true });
      if (recognized) {
        const profile = await getCurrentProfile();
        await post(systemCtx("shopify-sync"), { type: "order_refund", date: karachiDate(), refundId: String(res.upsertedId), amountMinor: r.amountMinor, storeId }, profile);
      }
    }
  }
}

async function syncShopify(i: IntegrationDoc, sinceOverride?: string) {
  const a = shopifyAdapter(i.refId, i.mode, creds(i));
  const since = sinceOverride ?? i.cursor ?? new Date(Date.now() - 30 * 86_400_000).toISOString();
  let cursor: string | null = null;
  let count = 0;
  let maxUpdated = since;
  do {
    const page = await a.fetchOrdersUpdatedSince(since, cursor);
    for (const o of page.orders) {
      await upsertOrder(i.orgId, i.refId, o);
      if (o.updatedAt > maxUpdated) maxUpdated = o.updatedAt;
      count++;
    }
    cursor = page.nextCursor;
  } while (cursor);
  if (!sinceOverride) await (await icol()).updateOne({ _id: i._id }, { $set: { cursor: maxUpdated } });
  await runMatching(systemCtx("shopify-sync"));
  return { orders: count };
}

// ---------------- Couriers ----------------

async function syncCourier(i: IntegrationDoc, range?: { from: string; to: string }) {
  const ctx = systemCtx(`courier-sync:${i.provider}`);
  const db = await getDb();
  const bookedAt = async (cn: string) => (await db.collection<ShipmentDoc>("shipments").findOne({ orgId: i.orgId, courierId: i.refId, cn }))?.bookedAt;
  const cache = new Map<string, Date | undefined>();
  const a = courierAdapter(i.provider as "leopards", i.mode, creds(i), (cn) => cache.get(cn));
  let intake = 0;
  // 1. Courier-first intake by date range when the API supports it (Leopards getBookedPacketLastStatus).
  if (a.listBookings) {
    const r = range ?? { from: addDays(karachiDate(), -7), to: karachiDate() };
    for (const s of await a.listBookings(r)) {
      await upsertShipment(ctx, i.refId, s, "api");
      intake++;
    }
  }
  // 2. Poll tracking for open shipments.
  const open = await shipmentsToPoll(i.orgId, i.refId, i.settings.pollHours ?? 4);
  for (const s of open) cache.set(s.cn, await bookedAt(s.cn));
  const snaps = a.fetchTrackingBatch ? await a.fetchTrackingBatch(open.map((s) => s.cn)) : await Promise.all(open.map((s) => a.fetchTracking(s.cn)));
  const found = new Set<string>();
  for (const snap of snaps) {
    const sh = open.find((s) => s.cn === snap.cn.toUpperCase());
    if (sh) {
      found.add(sh._id);
      await applyTracking(ctx, sh._id, snap);
    }
  }
  const missed = open.filter((s) => !found.has(s._id)).map((s) => s._id);
  if (missed.length) {
    await db.collection<ShipmentDoc>("shipments").updateMany({ _id: { $in: missed } }, { $inc: { pollMisses: 1 } as never, $set: { lastPolledAt: new Date() } });
    await db.collection<ShipmentDoc>("shipments").updateMany({ _id: { $in: missed }, pollMisses: { $gte: 3 } } as never, { $set: { pollStopped: true } as never });
  }
  // 3. Settlements by API where documented (Leopards getShippingCharges, Sonic /payments).
  let settlements = 0;
  let settlementError: string | undefined;
  if (i.mode === "live" && (a instanceof LeopardsAdapter || a instanceof TraxAdapter)) {
    const unsettled = await db.collection<ShipmentDoc>("shipments").find({ orgId: i.orgId, courierId: i.refId, settlementId: null, normalizedStatus: { $in: ["delivered", "returned_to_origin"] } }).limit(500).toArray();
    try {
      settlements = await recordApiSettlements(ctx, i, a, unsettled);
    } catch (e) {
      // Tracking was already saved above; a failing payments endpoint must not fail (and retry) the whole sync.
      settlementError = (e as Error).message.slice(0, 200);
      console.error("[settlements]", i.provider, settlementError);
    }
  }
  if (intake) await runMatching(ctx);
  return { intake, polled: open.length, settlements, ...(settlementError ? { settlementError } : {}) };
}


/** Pull paid-out settlements for delivered/returned CNs and post each exactly once (keyed by the courier's reference). */
async function recordApiSettlements(ctx: ReturnType<typeof systemCtx>, i: IntegrationDoc, a: LeopardsAdapter | TraxAdapter, unsettled: ShipmentDoc[]) {
  if (!unsettled.length) return 0;
  const db = await getDb();
  const known = new Set((await db.collection("cod_settlements").distinct("reference", { orgId: i.orgId, courierId: i.refId })) as string[]);
  const statusByCn = new Map(unsettled.map((x) => [x.cn, x.normalizedStatus]));
  const codByCn = new Map(unsettled.map((x) => [x.cn, x.codAmountMinor ?? 0]));
  let n = 0;
  for (const s of await a.fetchSettlementsForCns(unsettled.map((x) => x.cn), codByCn)) {
    if (known.has(s.reference)) continue;
    // The courier reports the booked collect amount even for returned parcels; nothing was collected on those.
    for (const l of s.lines) if (statusByCn.get(l.cn.toUpperCase()) === "returned_to_origin") l.codMinor = 0;
    s.netReceivedMinor = s.lines.reduce((t, l) => t + l.codMinor - l.freightMinor - l.codFeeMinor - l.returnFeeMinor, 0);
    await recordSettlement(ctx, { ...s, courierId: i.refId, source: "api", date: s.date || karachiDate() });
    n++;
  }
  return n;
}

/** Courier webhook (Leopards Push API). Returns number of events stored. */
export async function handleCourierWebhook(integrationId: string, body: unknown, headers: Record<string, string>, opts?: { defer?: (work: Promise<unknown>) => void }) {
  const i = await (await icol()).findOne({ _id: integrationId });
  if (!i || i.type !== "courier" || !i.enabled) throw Object.assign(new Error("Unknown integration"), { status: 404 });
  const a = courierAdapter(i.provider as "leopards", i.mode, creds(i));
  if (!a.handleWebhook) throw Object.assign(new Error("Webhooks not supported for this courier"), { status: 400 });
  const process = async () => {
    const snaps = await a.handleWebhook!(body, headers);
    const ctx = systemCtx(`webhook:${i.provider}`);
    const ids: string[] = [];
    for (const s of snaps) {
      const id = await upsertShipment(ctx, i.refId, s, "webhook");
      if (id) ids.push(id);
    }
    if (ids.length) await runMatching(ctx, ids);
    // Sonic's Payment Status webhook: record the payout as soon as it lands instead of waiting for the next poll.
    if (a instanceof TraxAdapter && i.mode === "live" && snaps.length) {
      const db = await getDb();
      const unsettled = await db.collection<ShipmentDoc>("shipments").find({ orgId: i.orgId, courierId: i.refId, cn: { $in: snaps.map((x) => x.cn.toUpperCase()) }, settlementId: null, normalizedStatus: { $in: ["delivered", "returned_to_origin"] } }).toArray();
      await recordApiSettlements(ctx, i, a, unsettled);
    }
    await (await icol()).updateOne({ _id: i._id }, { $set: { lastSuccessAt: new Date() } });
    return snaps.length;
  };
  // Sonic gives a webhook 3 seconds and blocks the subscription after 5 failures, so validate fast, answer, and do the work after.
  if (a instanceof TraxAdapter && opts?.defer) {
    a.webhookCns(body);
    opts.defer(process().catch((e) => console.error("[trax webhook]", (e as Error).message)));
    return 0;
  }
  return process();
}

/** The live adapter for a courier, or a clear error. Booking never runs against mocks. */
export async function liveCourierAdapter(orgId: string, courierId: string) {
  const i = await (await icol()).findOne({ orgId, type: "courier", refId: courierId });
  if (!i) throw new BusinessError("Courier integration not found");
  if (i.mode !== "live" || !i.credentialsEnc) throw new BusinessError(`${i.label} is not in Live mode with credentials saved (Integrations page)`);
  if (!i.enabled) throw new BusinessError(`${i.label} integration is disabled`);
  return courierAdapter(i.provider as "trax", "live", creds(i));
}

/**
 * Add CNs the user pasted. With a live courier each CN is looked up first: unknown CNs are rejected (typos, or the wrong
 * courier selected) and known ones are stored with their real status, COD and consignee instead of an empty "booked" row.
 * Without live credentials (mock mode) the CNs are stored as-is and picked up by the next poll.
 */
export async function addCnsVerified(ctx: Ctx, courierId: string, text: string) {
  requirePerm(ctx, "shipments:manage");
  const cns = [...new Set(text.split(/[\s,;]+/).map((x) => x.trim()).filter((x) => /^[A-Za-z0-9-]{6,30}$/.test(x)))];
  if (!cns.length) throw new BusinessError("No valid CN numbers found");
  let a;
  try {
    a = await liveCourierAdapter(ctx.orgId, courierId);
  } catch {
    return { added: await addCnsByPaste(ctx, courierId, text), rejected: [] as string[], verified: false };
  }
  const added: string[] = [];
  const rejected: string[] = [];
  for (const cn of cns) {
    try {
      const [snap] = a.fetchTrackingBatch ? await a.fetchTrackingBatch([cn]) : [await a.fetchTracking(cn)];
      if (!snap) {
        rejected.push(`${cn} (not found at this courier)`);
        continue;
      }
      await upsertShipment(ctx, courierId, snap, "paste");
      added.push(cn);
    } catch (e) {
      rejected.push(`${cn} (${(e as Error).message.slice(0, 80)})`);
    }
  }
  if (added.length) await runMatching(ctx);
  await audit(ctx, "shipments.paste", "courier", courierId, null, { added: added.length, rejected: rejected.length });
  return { added: added.length, rejected, verified: true };
}

export async function tcsSettlementByInvoice(ctx: Ctx, integrationId: string, invoiceNo: string) {
  requirePerm(ctx, "import:upload");
  const i = await (await icol()).findOne({ _id: integrationId, orgId: ctx.orgId });
  if (!i) throw new BusinessError("Integration not found");
  const a = courierAdapter("tcs", i.mode, creds(i));
  if (!(a instanceof TcsAdapter)) throw new BusinessError("TCS API is not live yet — use CSV import");
  const s = await a.fetchSettlementByInvoice(invoiceNo);
  if (!s) throw new BusinessError("No lines found for that invoice");
  return recordSettlement(ctx, { ...s, courierId: i.refId, source: "api" });
}

// ---------------- Meta Ads ----------------

export async function upsertAdRows(orgId: string, adAccountId: string, rows: AdInsightRow[]) {
  const db = await getDb();
  const acct = await db.collection("ad_accounts").findOne({ orgId, _id: adAccountId as never });
  const map = (acct?.campaignMap ?? {}) as Record<string, { division: "local-ecom" | "other"; storeId?: string }>;
  let changed = 0;
  for (const r of rows) {
    const m = map[r.campaignId];
    const allocation = m ? (m.division === "local-ecom" ? "division" : "other_division") : (acct?.storeIds?.length === 1 && acct?.dedicated ? "division" : "unallocated");
    const storeId = m?.storeId ?? (acct?.storeIds?.length === 1 ? acct.storeIds[0] : null);
    const key = { orgId, adAccountId, date: r.date, campaignId: r.campaignId };
    // A row the owner edited or deleted by hand keeps its manual value; Meta restatements don't overwrite it.
    if (await db.collection("ad_spend_daily").countDocuments({ ...key, manualOverride: { $exists: true } }, { limit: 1 })) continue;
    const res = await db.collection("ad_spend_daily").findOneAndUpdate(
      key,
      { $setOnInsert: { _id: newId() as never, createdAt: new Date() }, $set: { campaignName: r.campaignName, spendMinor: r.spendMinor, impressions: r.impressions, clicks: r.clicks, purchases: r.purchases, revenueMinor: r.revenueMinor, currency: r.currency, allocation, storeId, updatedAt: new Date() } },
      { upsert: true, returnDocument: "after" },
    );
    if (res) changed += await postAdRow(orgId, res as never);
  }
  return changed;
}

/** Post (or restate) one ad spend row. Restatements reverse the previous posting and post the new amount. */
export async function postAdRow(orgId: string, row: { _id: string; date: string; spendMinor: number; allocation: string; storeId?: string | null; postedEntryId?: string | null; postedMinor?: number | null; postVersion?: number }) {
  const want = row.allocation === "division" ? row.spendMinor : 0;
  const have = row.postedMinor ?? 0;
  if (want === have) return 0;
  const db = await getDb();
  const ctx = systemCtx("meta-sync");
  const periodOpen = async (d: string) => {
    const p = await db.collection("periods").findOne({ orgId, periodId: d.slice(0, 7) });
    return !p || p.status === "open";
  };
  const date = (await periodOpen(row.date)) ? row.date : karachiDate();
  if (row.postedEntryId) await reverseEntry(ctx, row.postedEntryId, date, "Meta restatement");
  const v = (row.postVersion ?? 0) + 1;
  let entryId: string | null = null;
  if (want > 0) {
    const profile = await getProfileFor(row.date, orgId);
    const e = await post(ctx, { type: "ad_spend_day", date, adSpendId: `${row._id}:v${v}`, amountMinor: want, storeId: row.storeId ?? undefined }, profile);
    entryId = e?._id ?? null;
  }
  await db.collection("ad_spend_daily").updateOne({ _id: row._id as never }, { $set: { postedEntryId: entryId, postedMinor: want, postVersion: v } });
  return 1;
}

export async function assignCampaign(ctx: Ctx, adAccountId: string, campaignId: string, division: "local-ecom" | "other", storeId?: string) {
  requirePerm(ctx, "integrations:manage");
  const db = await getDb();
  await db.collection("ad_accounts").updateOne({ _id: adAccountId as never, orgId: ctx.orgId }, { $set: { [`campaignMap.${campaignId}`]: { division, storeId: storeId || undefined } } });
  const rows = await db.collection("ad_spend_daily").find({ orgId: ctx.orgId, adAccountId, campaignId }).toArray();
  for (const r of rows) {
    await db.collection("ad_spend_daily").updateOne({ _id: r._id }, { $set: { allocation: division === "local-ecom" ? "division" : "other_division", storeId: storeId || null } });
    await postAdRow(ctx.orgId, { ...(r as unknown as Parameters<typeof postAdRow>[1]), allocation: division === "local-ecom" ? "division" : "other_division", storeId: storeId || null });
  }
  await audit(ctx, "ads.assign_campaign", "ad_account", adAccountId, null, { campaignId, division, storeId });
}

async function syncMeta(i: IntegrationDoc, range?: { from: string; to: string }) {
  const a = metaAdapter(i.mode, creds(i));
  const restate = i.settings.restateDays ?? 7;
  const r = range ?? { from: addDays(karachiDate(), -restate), to: karachiDate() };
  const db = await getDb();
  const acct = await db.collection("ad_accounts").findOne({ _id: i.refId as never });
  const rows = (await a.fetchDailyInsights(acct?.externalId ?? i.refId, r.from, r.to)).filter((x) => x.currency === "PKR" || (() => { throw new Error(`Unexpected currency ${x.currency}; v1 is PKR only`); })());
  return { rows: rows.length, posted: await upsertAdRows(i.orgId, i.refId, rows) };
}

/**
 * Owner correction of one day's ad spend. The ledger stays append-only: postAdRow reverses the previous posting
 * and posts the new amount (into the current period if the row's period is closed). Delete = amount 0, hidden from lists.
 */
/** Manual money changes are refused in a period that is closing, closed or final (never silently re-dated). */
async function assertPeriodOpen(orgId: string, date: string) {
  const p = await (await getDb()).collection("periods").findOne({ orgId, periodId: date.slice(0, 7) });
  if (p && p.status !== "open") throw new BusinessError(`Period ${date.slice(0, 7)} is not open (${p.status}); spend for that month can no longer be changed`);
}

/** Ad spend typed in by hand (not from Meta). A store is required; the day is posted to the ledger like a synced row. */
export async function addManualAdSpend(ctx: Ctx, input: { date: string; amountMinor: number; storeName: string; confirmNewStore?: boolean; adAccountId?: string; label?: string; note: string }): Promise<string> {
  requirePerm(ctx, "journal:adjust");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(new Date(`${input.date}T00:00:00Z`).getTime()) || new Date(`${input.date}T00:00:00Z`).toISOString().slice(0, 10) !== input.date) throw new BusinessError("Enter a valid date");
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new BusinessError("Amount must be more than zero");
  if (!input.note.trim()) throw new BusinessError("Add a note (what was this spend for?)");
  const db = await getDb();
  const adAccountId = input.adAccountId?.trim() || "manual";
  if (adAccountId !== "manual" && !(await db.collection("ad_accounts").findOne({ _id: adAccountId as never, orgId: ctx.orgId }))) throw new BusinessError("Ad account not found");
  const { storeId } = await findOrCreateManualStore(ctx, input.storeName, { confirmNew: input.confirmNewStore });
  await assertPeriodOpen(ctx.orgId, input.date);
  const id = newId();
  const row = { _id: id as never, orgId: ctx.orgId, adAccountId, date: input.date, campaignId: `manual:${id}`, campaignName: input.label?.trim() || "Manual spend", spendMinor: input.amountMinor, impressions: 0, clicks: 0, purchases: 0, revenueMinor: 0, allocation: "division", storeId, source: "manual", note: input.note.trim(), createdAt: new Date(), createdBy: ctx.userId, updatedAt: new Date() };
  await db.collection("ad_spend_daily").insertOne(row);
  await postAdRow(ctx.orgId, row as never);
  await audit(ctx, "ads.add_spend", "ad_spend", id, null, { date: input.date, amountMinor: input.amountMinor, storeId, adAccountId });
  return id;
}

/** Add another ad account (Meta or a manual-only one). Meta sync is optional: credentials are entered on the Integrations page. */
export async function createAdAccount(ctx: Ctx, input: { label: string; externalId?: string; currency?: string; syncFromMeta?: boolean }): Promise<string> {
  requirePerm(ctx, "integrations:manage");
  const label = input.label.trim();
  if (!label) throw new BusinessError("Give the ad account a name");
  const externalId = (input.externalId ?? "").trim().replace(/^act_/i, "");
  if (input.syncFromMeta && !/^\d{5,}$/.test(externalId)) throw new BusinessError("Meta sync needs the numeric ad account id");
  const currency = (input.currency || "PKR").toUpperCase();
  if (currency !== "PKR") throw new BusinessError("Only PKR ad accounts are supported");
  const db = await getDb();
  if (await db.collection("ad_accounts").findOne({ orgId: ctx.orgId, label: { $regex: `^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" } })) throw new BusinessError("An ad account with this name already exists");
  if (externalId && (await db.collection("ad_accounts").findOne({ orgId: ctx.orgId, externalId }))) throw new BusinessError("This ad account id is already added");
  const id = newId();
  await db.collection("ad_accounts").insertOne({ _id: id as never, orgId: ctx.orgId, externalId: externalId || `manual-${id}`, label, currency, storeIds: [], pixelIds: [], status: "active", dedicated: false, campaignMap: {}, createdAt: new Date() });
  if (input.syncFromMeta) {
    await db.collection("integrations").insertOne({ _id: `int-meta-${id}` as never, orgId: ctx.orgId, type: "meta", provider: "meta", label: `Meta Ads — ${label}`, refId: id, mode: "live", credentialsEnc: null, enabled: false, settings: { restateDays: 7, apiVersion: "v24.0" }, cursor: null, lastSuccessAt: null, lastError: null, errorCount: 0, createdAt: new Date() });
  }
  await audit(ctx, "ads.create_account", "ad_account", id, null, { label, externalId, syncFromMeta: !!input.syncFromMeta });
  return id;
}

/** Rename an ad account. */
export async function renameAdAccount(ctx: Ctx, id: string, label: string) {
  requirePerm(ctx, "integrations:manage");
  const clean = label.trim();
  if (!clean) throw new BusinessError("Give the ad account a name");
  const db = await getDb();
  const cur = await db.collection("ad_accounts").findOne({ _id: id as never, orgId: ctx.orgId });
  if (!cur) throw new BusinessError("Ad account not found");
  const clash = await db.collection("ad_accounts").findOne({ orgId: ctx.orgId, _id: { $ne: id as never }, label: { $regex: `^${clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" } });
  if (clash) throw new BusinessError("An ad account with this name already exists");
  await db.collection("ad_accounts").updateOne({ _id: id as never }, { $set: { label: clean } });
  await db.collection("integrations").updateOne({ orgId: ctx.orgId, type: "meta", refId: id }, { $set: { label: `Meta Ads — ${clean}` } });
  await audit(ctx, "ads.rename_account", "ad_account", id, { label: cur.label }, { label: clean });
}

/** Delete an ad account that has no spend rows (its unused Meta integration goes with it). */
export async function deleteAdAccount(ctx: Ctx, id: string) {
  requirePerm(ctx, "integrations:manage");
  const db = await getDb();
  const cur = await db.collection("ad_accounts").findOne({ _id: id as never, orgId: ctx.orgId });
  if (!cur) throw new BusinessError("Ad account not found");
  if (await db.collection("ad_spend_daily").findOne({ orgId: ctx.orgId, adAccountId: id })) throw new BusinessError(`"${cur.label}" has spend rows. Move or delete them first.`);
  await db.collection("integrations").deleteMany({ orgId: ctx.orgId, type: "meta", refId: id });
  await db.collection("ad_accounts").deleteOne({ _id: id as never });
  await audit(ctx, "ads.delete_account", "ad_account", id, { label: cur.label, externalId: cur.externalId }, null);
}

/** Move one spend row to another store and/or ad account. Ledger: old posting reversed, new one posted for the new store. */
export async function reassignAdSpend(ctx: Ctx, rowId: string, input: { storeName?: string; confirmNewStore?: boolean; adAccountId?: string; note: string }) {
  requirePerm(ctx, "journal:adjust");
  const note = input.note.trim();
  if (!note) throw new BusinessError("Give a reason for the change");
  const db = await getDb();
  const col = db.collection("ad_spend_daily");
  const row = await col.findOne({ _id: rowId as never, orgId: ctx.orgId });
  if (!row || row.deletedAt) throw new BusinessError("Ad spend row not found");
  await assertPeriodOpen(ctx.orgId, row.date);
  const set: Record<string, unknown> = { updatedAt: new Date() };
  let storeId: string | null = row.storeId ?? null;
  if (input.storeName?.trim()) {
    storeId = (await findOrCreateManualStore(ctx, input.storeName, { confirmNew: input.confirmNewStore })).storeId;
    set.storeId = storeId;
    set.allocation = "division";
  }
  if (input.adAccountId && input.adAccountId !== row.adAccountId) {
    if (row.source !== "manual") throw new BusinessError("Synced Meta rows stay with their ad account; only the store can be changed");
    if (input.adAccountId !== "manual" && !(await db.collection("ad_accounts").findOne({ _id: input.adAccountId as never, orgId: ctx.orgId }))) throw new BusinessError("Ad account not found");
    set.adAccountId = input.adAccountId;
  }
  if (Object.keys(set).length === 1) throw new BusinessError("Nothing to change");
  if (row.postedEntryId && set.storeId && set.storeId !== row.storeId) {
    await reverseEntry(systemCtx("meta-sync"), row.postedEntryId, row.date, "Ad spend moved to another store");
    set.postedEntryId = null;
    set.postedMinor = 0;
  }
  const after = await col.findOneAndUpdate({ _id: rowId as never, orgId: ctx.orgId }, { $set: set }, { returnDocument: "after" });
  await postAdRow(ctx.orgId, after as never);
  await audit(ctx, "ads.reassign_spend", "ad_spend", rowId, { storeId: row.storeId, adAccountId: row.adAccountId }, { storeId, adAccountId: set.adAccountId ?? row.adAccountId, note });
}

export async function overrideAdSpend(ctx: Ctx, rowId: string, input: { amountMinor?: number; remove?: boolean; note: string }) {
  requirePerm(ctx, "journal:adjust");
  const remove = !!input.remove;
  const note = input.note.trim() || (remove ? "Deleted" : "");
  if (!note) throw new BusinessError("Give a reason for the change");
  const amount = remove ? 0 : input.amountMinor;
  if (amount == null || !Number.isSafeInteger(amount) || amount < 0) throw new BusinessError("Amount must be zero or more");
  const db = await getDb();
  const col = db.collection("ad_spend_daily");
  const row = await col.findOne({ _id: rowId as never, orgId: ctx.orgId });
  if (!row) throw new BusinessError("Ad spend row not found");
  if (row.deletedAt) throw new BusinessError("This row was already deleted");
  await assertPeriodOpen(ctx.orgId, row.date);
  const meta = row.manualOverride?.meta ?? { spendMinor: row.spendMinor, revenueMinor: row.revenueMinor, purchases: row.purchases };
  const set: Record<string, unknown> = {
    spendMinor: amount,
    manualOverride: { meta, byUserId: ctx.userId, byName: ctx.userName, at: new Date(), note },
    updatedAt: new Date(),
    ...(remove ? { deletedAt: new Date(), revenueMinor: 0, purchases: 0 } : {}),
  };
  const after = await col.findOneAndUpdate({ _id: rowId as never, orgId: ctx.orgId }, { $set: set }, { returnDocument: "after" });
  await postAdRow(ctx.orgId, after as never);
  await audit(ctx, remove ? "ads.delete_spend" : "ads.edit_spend", "ad_spend", rowId, { spendMinor: row.spendMinor, date: row.date, campaignId: row.campaignId }, { spendMinor: amount, note });
}

export async function payCardBill(ctx: Ctx, amountMinor: number, date: string, ref: string) {
  requirePerm(ctx, "withdrawal:pay");
  const profile = await getProfileFor(date);
  await post(ctx, { type: "card_bill_paid", date, refId: ref, amountMinor }, profile);
}

// ---------------- Runner ----------------

export async function runIntegration(integrationId: string, params: { from?: string; to?: string } = {}) {
  const i = await (await icol()).findOne({ _id: integrationId });
  if (!i || !i.enabled) return null;
  const range = params.from && params.to ? { from: params.from, to: params.to } : undefined;
  if (i.type === "shopify") return recordRun(i, "shopify", () => syncShopify(i, range ? new Date(range.from).toISOString() : undefined));
  if (i.type === "courier") return recordRun(i, "courier", () => syncCourier(i, range));
  return recordRun(i, "meta", () => syncMeta(i, range));
}

export async function listIntegrations(orgId: string) {
  return (await icol()).find({ orgId }).sort({ type: 1, label: 1 }).toArray();
}

export { periodBounds };
