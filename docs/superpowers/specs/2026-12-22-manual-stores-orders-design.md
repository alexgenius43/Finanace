# Manual (WhatsApp / social) stores, orders, and store-required spend — design

Status: draft for approval. Nothing is built yet.

## Intent and why
Part of the business sells through WhatsApp and social inboxes. Those orders are closed in chat and never reach Shopify; labels are made straight from the Trax portal. Today those parcels have no order behind them, so no exact cost of goods, no store attribution, and no profit. The owner wants to log these orders in the app, with items tied to Stock, then book Trax and print the label from the same place. The owner also wants every ad / expense transaction to carry a store, and to be viewable, editable and deletable.

## Goals
1. Log a manual order: customer, phone, address, city, items (SKU from Stock, quantity, price), COD amount, and a **store name typed in the form**.
2. Typing a new store name creates that store on the spot (platform `manual`); typing an existing name reuses it. Stores then appear in every store picker (ads, expenses, filters).
3. From a saved order: book Trax (form prefilled) and print the label; the new shipment is linked to the order automatically, so COGS is exact (from Stock average cost) and profit by store is correct.
4. Orders can be viewed, edited (until a shipment is booked from them), and cancelled/deleted with an audit trail.
5. Ad spend: add manual entries; **store is required on every entry**; every entry can be read, edited, deleted (with a reason).
6. Expenses: store required where it makes sense; read / edit / delete with audit.

## Non-goals
- No WhatsApp or social-media API integration; orders are typed in by hand.
- No new courier. Booking uses the existing Trax in-app booking.
- No change to how Shopify orders sync (they are disabled and cleared for now; live Shopify will use the same `orders` collection).
- No customer-facing pages.

## Anti-goals (a failure even if it "works")
- Profit by store that silently ignores manual orders, or counts them twice once Shopify is connected.
- An edit or delete that changes posted ledger figures without a reversal and an audit entry.
- Duplicate stores from typos going unnoticed (see Open calls).

## Approaches
- **A (chosen direction): reuse the `orders` collection.** A manual order is an ordinary order with `source: "manual"`. Matching, `linkShipment`, `exactCogs`, settlement and reports all keep working. Least new code, one profit path.
- B: separate `manual_orders` collection. Would duplicate matching and COGS logic and risk the two paths disagreeing. Rejected.
- C: only add item lines to the booking form, no order record. Gives no order history, no edit, weak linking. Rejected.

The owner agreed with A and asked that the store name be typed on the order rather than pre-created.

## Design (approach A)

**Data**
- `stores`: add `platform: "manual"` stores created from a typed name (name normalised: trimmed, case-insensitive match). Keep `shopify` stores as they are.
- `orders`: manual orders use the existing shape (`name`, `storeId`, `customer`, `lineItems[{sku,title,quantity,priceMinor,unitCostMinor?}]`, `totalMinor`, `paymentMethod: "cod"`, `status`) plus `source: "manual"`, `createdBy`, and `shipmentId?` once booked. Order name is generated per store (e.g. `WA-0001`), unique per store, and is sent to Trax as the `order_id`, so Sonic's per-shipper uniqueness still guards double booking.
- Line items store the SKU; cost is read from Stock at link time (existing `exactCogs`).

**Screens**
- Orders page gets a "New order" button and a Source filter (shopify / manual). Manual rows are clickable.
- New/edit order form as sketched in the conversation; actions: Save, Save & book Trax. The Trax booking page can be opened from an order with fields prefilled.
- Order detail: items, totals, linked shipment and CN, label print, edit (while unbooked), cancel/delete.
- Ads page: "Add spend" form (date, amount, store required, optional note/campaign label) writing a manual `ad_spend_daily` row posted to the ledger like synced rows; edit and delete exist already and are reused for manual rows. Rows with no store are not allowed to be created manually; synced rows that are unallocated stay in the existing queue.
- Expenses: store field required when the category is store-attributable (decided per category in the profile; default required), plus edit and delete of an expense with reversal and audit.

**Rules**
- Edit/delete of anything that already posted to the ledger posts a reversal and keeps history (reuse the pattern in `overrideAdSpend`); a reason is required.
- Closed/final periods: no edits, same as today.
- Permissions: manual orders under `shipments:manage`; ad and expense edit/delete under the existing `journal:adjust` / expense permissions (owner).

**Testing**
Unit tests for order creation (name generation, store find-or-create), line-item COGS via `exactCogs`, and ad-spend add/edit/delete reversal. Existing integrations tests stay green. Manual check of the full flow on production: new order → book Trax → CN appears linked → label prints.

## Open calls (my choices, easy to change)
1. Store typos: the form suggests existing store names as you type, and a new name asks for one confirmation before creating a store.
2. Order numbers use a per-store prefix (`WA-0001`). Say so if you want a different format.
3. Expenses: "store required" applies by category default; the owner can make a category store-optional.
4. Orders can be edited only until a shipment is booked from them; after that, cancel and re-create.
5. Prices are entered per item; the COD amount defaults to the sum and can be overridden (discount/delivery).

## Left to the builder
File layout, form components, exact validation messages, the label-print button wiring (the label proxy route already exists), and migrations for the new fields.
