/**
 * One-off migration: switch the live Agreement Profile to a sole owner (100%, owner-only approvals, no withdrawal cap).
 * Creates and activates a NEW profile version; history and closed periods are untouched.
 *   pnpm --filter @delta/db exec tsx --env-file-if-exists=../../.env scripts/sole-owner.ts
 * Uses MONGODB_URI from the environment, so run it with the Railway URI to migrate production.
 */
import { toSoleOwner, AgreementProfile } from "@delta/config-schema";
import { karachiDate } from "@delta/core";
import { applyDraft, closeDb, createDraft, getCurrentProfile, getDb, ORG_ID, systemCtx } from "../src";

async function main() {
  const current = await getCurrentProfile();
  if (current.partners.length === 1 && current.partners[0]!.sharePct === 100) {
    console.log(`Already sole-owner (v${current.version}). Nothing to do.`);
    return;
  }
  const db = await getDb();
  const lastClosed = await db.collection("periods").find({ orgId: ORG_ID, status: { $in: ["closing", "closed", "final"] } }).sort({ periodId: -1 }).limit(1).next();
  let effectiveFrom = karachiDate();
  if (lastClosed) {
    const [y, m] = (lastClosed.periodId as string).split("-").map(Number);
    effectiveFrom = `${m === 12 ? y! + 1 : y}-${String(m === 12 ? 1 : m! + 1).padStart(2, "0")}-01`;
  }
  const { version: _v, status: _s, ...rest } = current;
  const next = AgreementProfile.parse({ ...toSoleOwner({ ...current }), effectiveFrom, version: current.version + 1, status: "draft" });
  const ctx = systemCtx();
  const d = await createDraft(ctx, { ...rest, ...next }, "Sole owner: 100% share, owner-only approvals");
  await applyDraft(ctx, d.version);
  console.log(`Activated v${d.version}, effective from ${effectiveFrom}.`);
}
main().then(closeDb, async (e) => { console.error(e); await closeDb(); process.exit(1); });
