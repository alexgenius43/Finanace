# Manual stores, orders, and store-required spend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the owner log WhatsApp/social orders (items tied to Stock) under a typed store name, book Trax and print the label from the order, and require a store on every manually entered ad spend and store-attributable expense, with read/edit/delete on each.

**Architecture:** Manual orders are ordinary documents in the existing `orders` collection with `source: "manual"`, so `linkShipment` / `exactCogs` / settlement / reports need no change. Pure rules (name normalising, order numbers, totals) live in `packages/core`; Mongo services in `packages/db/src/services`; pages and server actions in `apps/web/app/(app)`. Edits/deletes of anything posted use the existing reverse-and-repost pattern (`reverseEntry`, `postAdRow`).

**Tech Stack:** TypeScript, Next.js 16 server actions, MongoDB, vitest (core), pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-12-22-manual-stores-orders-design.md`

## Global Constraints
- Store names match case-insensitively after trim; platform `manual` for created stores.
- Order name format `<PREFIX>-<4-digit seq>` (e.g. `WA-0001`), unique per store; sent to Trax as `orderRef`.
- A manual order is editable only until a shipment is booked from it; afterwards cancel and re-create.
- Edit/delete of posted money requires a reason, posts a reversal, writes an audit entry, and is refused in closed/final periods.
- `packages/core` coverage gate stays 100% (`pnpm --filter @delta/core coverage`).
- Permissions: manual orders `shipments:manage`; ad spend edit/delete `journal:adjust`; expense edit/delete `journal:adjust`.
- Money is integer minor units; UI input via `parsePKR`.
- Do not touch the user's other uncommitted files; stage only files named in each task.

## Review Focus
- Two store names differing only by case/spaces ("Delta WA", " delta wa ") must resolve to one store.
- Two orders saved at the same moment for one store must not share an order number.
- An order with a SKU missing from Stock must save, and later show COGS as estimated (not crash `exactCogs`).
- Quantity 0, negative price, empty items list, or COD below zero must be rejected with a clear message.
- Editing an order after its shipment is booked must be refused.
- Deleting ad spend / expense in a closed period must be refused, not silently re-dated.

---

### Task 1: Pure rules in core
**Files:** Create `packages/core/src/manual-orders.ts`; modify `packages/core/src/index.ts` (export); test `packages/core/test/manual-orders.test.ts`.

**Interfaces:**
- Produces: `normalizeStoreName(raw: string): string` (trim, collapse spaces, lowercase key); `storePrefix(name: string): string` (up to 3 letters/digits, uppercase, fallback `"ST"`); `formatOrderName(prefix: string, seq: number): string`; `computeOrderTotals(items: {sku?: string; title: string; quantity: number; priceMinor: number}[], codOverrideMinor?: number): { subtotalMinor: number; totalMinor: number }` — throws `Error` with messages: `"Add at least one item"`, `"Quantity must be a whole number of 1 or more"`, `"Price cannot be negative"`, `"COD cannot be negative"`; `STORE_REQUIRED_CATEGORIES: readonly string[]` = `["cogs","ads","fulfilment_delivery","return_charges","payment_fees"]`.

- [ ] Write failing tests: `normalizeStoreName("  Delta  WA ") === "delta wa"`; `storePrefix("Delta WA") === "DEL"`, `storePrefix("!!") === "ST"`; `formatOrderName("WA", 7) === "WA-0007"`; totals sum `2×1500 + 1×500 = 3500`; override replaces total only; each error message above is thrown by its input (empty list, qty 0, qty 1.5, price -1, override -1).
- [ ] Run `pnpm --filter @delta/core test` — FAIL (module missing).
- [ ] Implement the five exports as specified; add the export line to `index.ts`.
- [ ] Run `pnpm --filter @delta/core test && pnpm --filter @delta/core coverage` — PASS, 100%.
- [ ] Commit: `git add packages/core/src/manual-orders.ts packages/core/src/index.ts packages/core/test/manual-orders.test.ts && git commit -m "core: manual order and store-name rules"`.

### Task 2: Manual stores and order service (db)
**Files:** Create `packages/db/src/services/manual-orders.ts`, `packages/db/scripts/manual-orders-check.ts`; modify `packages/db/src/index.ts` (export), `packages/db/src/setup.ts` (unique index `orders {orgId, storeId, name}` partial on `source:"manual"`; `store_counters` collection).

**Interfaces:**
- Consumes: Task 1 exports; `audit`, `BusinessError`, `newId`, `requirePerm`, `Ctx` from `../context`.
- Produces:
  - `findOrCreateManualStore(ctx: Ctx, name: string, opts?: { confirmNew?: boolean }): Promise<{ storeId: string; created: boolean }>` — if no match and `confirmNew` is not true, throws `BusinessError("NEW_STORE: <name>")` so the UI can ask once.
  - `createManualOrder(ctx: Ctx, input: ManualOrderInput): Promise<{ orderId: string; name: string }>`
  - `updateManualOrder(ctx: Ctx, orderId: string, input: ManualOrderInput): Promise<void>` — throws `BusinessError("Already booked — cancel and re-create")` when `shipmentId` is set.
  - `cancelManualOrder(ctx: Ctx, orderId: string, reason: string): Promise<void>`
  - `listStoreNames(ctx: Ctx): Promise<{ id: string; name: string; platform: string }[]>`
  - `ManualOrderInput = { storeName: string; confirmNewStore?: boolean; customer: { name: string; phone: string; address: string; city: string }; items: { sku?: string; title: string; quantity: number; priceMinor: number }[]; codMinor?: number; note?: string }`

- [ ] Write `scripts/manual-orders-check.ts` against a scratch DB (`MONGODB_DB=delta_finance_check`, drops it at the end): asserts the Review Focus cases — case-insensitive store reuse, 20 concurrent `createManualOrder` calls on one store give 20 distinct names, unknown SKU saves, invalid items rejected, update-after-booking refused, `NEW_STORE` thrown without `confirmNew`.
- [ ] Run it — FAIL (functions missing). Command: `cd packages/db && MONGODB_DB=delta_finance_check pnpm exec tsx --env-file-if-exists=../../.env scripts/manual-orders-check.ts`.
- [ ] Implement the service. Order sequence via atomic `findOneAndUpdate({_id: storeId}, {$inc:{seq:1}}, {upsert:true, returnDocument:"after"})` on `store_counters`. Stored order doc fields: `source:"manual"`, `storeId`, `name`, `createdAt`, `customer`, `lineItems` (add `unitCostMinor` only if the SKU is in Stock), `subtotalMinor`, `totalMinor`, `paymentMethod:"cod"`, `status:"open"|"cancelled"`, `createdBy`, `note`, `shipmentId: null`. Audit every create/update/cancel.
- [ ] Re-run the check script — all assertions PASS.
- [ ] `pnpm -r --if-present typecheck` clean; commit named files.

### Task 3: Orders pages (list, new, detail)
**Files:** Modify `apps/web/app/(app)/orders/page.tsx` (New order button, Source filter `?source=manual|shopify`); create `apps/web/app/(app)/orders/new/page.tsx`, `orders/new/order-form.tsx`, `orders/[id]/page.tsx`, `orders/actions.ts`.

**Interfaces:**
- Consumes: Task 2 service; `act`, `str` from `@/lib/action`; stock list via `getDb().collection("stock_items")` for the SKU select.
- Produces: server actions `saveOrder(_: ActionState, fd: FormData)` (create or update by hidden `id`), `cancelOrder(_, fd)`; items posted as repeated `sku[]`, `title[]`, `qty[]`, `price[]` fields. Store field is a text input with a `<datalist>` of existing store names; on a `NEW_STORE:` error the form shows a confirm checkbox and resubmits with `confirmNewStore=on`.

- [ ] Build the form per the sketch: store name, customer fields, repeating item rows with "+ add item", COD defaulting to the live sum (editable), buttons Save and Save & book Trax.
- [ ] Order detail page: items, totals, linked CN/status, edit form (hidden when booked), cancel with reason.
- [ ] Manual check: `pnpm --filter web dev`, create a store-new order, see it listed with the Manual badge, edit it, cancel another.
- [ ] Typecheck; commit named files.

### Task 4: Book Trax from an order and auto-link
**Files:** Modify `packages/db/src/services/booking.ts` (new `bookManualOrder`), `apps/web/app/(app)/orders/actions.ts`, `apps/web/app/(app)/orders/[id]/page.tsx`; create `apps/web/app/(app)/orders/[id]/book/page.tsx`.

**Interfaces:**
- Consumes: `bookOne`, `BookingInput`, `linkShipment(ctx, shipmentId, orderId, strategy, confidence, system)` (from `couriers.ts`), `TRAX_COURIER_ID`.
- Produces: `bookManualOrder(ctx: Ctx, orderId: string, extra: { productTypeId: number; shippingModeId: number; pickupAddressId: number; weightKg: number; email?: string; instructions?: string }): Promise<BookOutcome>` — builds `BookingInput` from the order (`orderRef = order.name`, `description` = items joined, `quantity` = total quantity, `codRupees = totalMinor/100`), calls `bookOne`, then on success finds the shipment by CN, calls `linkShipment(..., "app_booking", 1, true)` and sets `orders.shipmentId`.

- [ ] Booking page prefilled from the order (reuse `bookingFormData`, `TRAX_PRODUCT_TYPES`, `TRAX_SHIPPING_MODES`); after success redirect to `/api/shipments/<cn>/label` (existing label route) when "Book & print" is used.
- [ ] If linking fails after Sonic accepted the booking, keep the booking as successful, log the error, and show "booked, link manually" (never report a failed booking).
- [ ] Verify with the Trax test environment key if available (`baseUrl https://app.sonic.pk/api`); otherwise unit-test the input mapping by extracting it into a pure function in `booking.ts` and testing in `packages/integrations`-style vitest or the check script.
- [ ] Typecheck; commit named files.

### Task 5: Manual ad spend with required store
**Files:** Modify `packages/db/src/services/sync.ts` (add `addManualAdSpend`), `apps/web/app/(app)/ads/actions.ts`, `apps/web/app/(app)/ads/page.tsx`.

**Interfaces:**
- Consumes: `postAdRow`, `overrideAdSpend`, `findOrCreateManualStore`.
- Produces: `addManualAdSpend(ctx: Ctx, input: { date: string; amountMinor: number; storeName: string; confirmNewStore?: boolean; label?: string; note: string }): Promise<string>` returning the row id; writes an `ad_spend_daily` row with `source:"manual"`, `allocation:"division"`, `storeId`, `spendMinor`, `campaignId: "manual:<label||id>"`, then `postAdRow`. Rejects non-positive amounts, empty store, and dates in closed/final periods. Requires `journal:adjust`.

- [ ] Extend `scripts/manual-orders-check.ts` (or a sibling check) to assert: add → ledger posted, edit via `overrideAdSpend` re-posts, delete reverses, closed-period date refused.
- [ ] Ads page: "Add spend" form (date, amount, store name with datalist, label, note); manual rows show Edit and Delete (existing actions).
- [ ] Typecheck; commit named files.

### Task 6: Expenses — store required, edit, delete
**Files:** Modify `packages/db/src/services/expenses.ts` (store rule in `createExpense`; add `updateExpense`, `voidExpense`), `apps/web/app/(app)/expenses/actions.ts`, `apps/web/app/(app)/expenses/page.tsx`.

**Interfaces:**
- Consumes: `STORE_REQUIRED_CATEGORIES`, `reverseEntry`, `post`.
- Produces: `updateExpense(ctx, id, patch: { amount?: string; date?: string; payee?: string; storeId?: string; memo?: string; reason: string })` and `voidExpense(ctx, id, reason: string)`; add `"voided"` to `ExpenseDoc["status"]`. For a posted expense: reverse its journal entry, repost with the new values (update) or just reverse (void). For pending/draft: edit in place / mark voided. Refused in closed/final periods. `createExpense` throws `BusinessError("Choose a store for this category")` when the category key is in `STORE_REQUIRED_CATEGORIES` and `storeId` is empty.

- [ ] Add check-script assertions: store-required rejection, update re-posts with the new amount, void reverses, closed-period refusal.
- [ ] Expenses page: store select defaults to a required choice for those categories; Edit and Void controls with a reason field.
- [ ] Typecheck; commit named files.

### Task 7: Verify, deploy, and hand over
- [ ] `pnpm -r --if-present typecheck && pnpm test` clean; run the check script once more.
- [ ] Deploy web and worker (same archive-and-`railway up` routine used so far, from a clean `git archive HEAD` copy) only after the owner approves.
- [ ] On production: create a manual order with a new store name, book Trax, confirm the CN is linked and the label opens; add a manual ad spend and edit/delete it.

## Self-review (spec coverage)
Typed store name → T1,T2,T3. Order logging with Stock items/COGS → T2,T4 (via existing `exactCogs`). Book + label → T4. View/edit/cancel orders → T3. Manual ad spend, store required, edit/delete → T5. Expenses store required, edit/delete → T6. Open calls 1–5 → T2 (`NEW_STORE` confirm), T1 (`WA-0001`), T1/T6 (category set), T2 (edit lock), T1 (COD override). Types consistent: `ManualOrderInput`, `findOrCreateManualStore`, `BookOutcome` used identically across tasks.
