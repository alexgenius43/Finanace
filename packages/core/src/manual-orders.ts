/** Pure rules for manual (WhatsApp / social) stores and orders. */

/** Key used to match store names: trimmed, single-spaced, lower-case. */
export const normalizeStoreName = (raw: string): string => raw.trim().replace(/\s+/g, " ").toLowerCase();

/** Up to 3 letters/digits, upper-case; "ST" when the name has none. Used as the order-number prefix. */
export const storePrefix = (name: string): string => name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 3).toUpperCase() || "ST";

/** "WA", 7 → "WA-0007". */
export const formatOrderName = (prefix: string, seq: number): string => `${prefix}-${String(seq).padStart(4, "0")}`;

export interface OrderItemInput {
  sku?: string;
  title: string;
  quantity: number;
  priceMinor: number;
}

/** Items → subtotal; the total is the subtotal unless the COD amount is overridden (discount, delivery). */
export function computeOrderTotals(items: OrderItemInput[], codOverrideMinor?: number): { subtotalMinor: number; totalMinor: number } {
  if (!items.length) throw new Error("Add at least one item");
  let subtotalMinor = 0;
  for (const it of items) {
    if (!Number.isInteger(it.quantity) || it.quantity < 1) throw new Error("Quantity must be a whole number of 1 or more");
    if (!Number.isFinite(it.priceMinor) || it.priceMinor < 0) throw new Error("Price cannot be negative");
    subtotalMinor += it.quantity * it.priceMinor;
  }
  if (codOverrideMinor != null && (!Number.isFinite(codOverrideMinor) || codOverrideMinor < 0)) throw new Error("COD cannot be negative");
  return { subtotalMinor, totalMinor: codOverrideMinor ?? subtotalMinor };
}

/** Expense categories that must carry a store. */
export const STORE_REQUIRED_CATEGORIES: readonly string[] = ["cogs", "ads", "fulfilment_delivery", "return_charges", "payment_fees"];
