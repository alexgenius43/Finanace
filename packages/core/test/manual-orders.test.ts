import { describe, expect, it } from "vitest";
import { computeOrderTotals, formatOrderName, normalizeStoreName, STORE_REQUIRED_CATEGORIES, storePrefix } from "../src/manual-orders";

describe("store names", () => {
  it("normalises case and spacing", () => {
    expect(normalizeStoreName("  Delta  WA ")).toBe("delta wa");
    expect(normalizeStoreName("delta wa")).toBe(normalizeStoreName(" DELTA   wa "));
  });
  it("derives a short prefix", () => {
    expect(storePrefix("Delta WA")).toBe("DEL");
    expect(storePrefix("!!")).toBe("ST");
    expect(storePrefix("a")).toBe("A");
  });
  it("formats order numbers", () => {
    expect(formatOrderName("WA", 7)).toBe("WA-0007");
    expect(formatOrderName("WA", 12345)).toBe("WA-12345");
  });
});

describe("order totals", () => {
  const item = (quantity: number, priceMinor: number) => ({ title: "Shawl", quantity, priceMinor });
  it("sums lines and lets COD override only the total", () => {
    expect(computeOrderTotals([item(2, 150_000), item(1, 50_000)])).toEqual({ subtotalMinor: 350_000, totalMinor: 350_000 });
    expect(computeOrderTotals([item(1, 100_000)], 90_000)).toEqual({ subtotalMinor: 100_000, totalMinor: 90_000 });
    expect(computeOrderTotals([item(1, 100_000)], 0).totalMinor).toBe(0);
  });
  it("rejects bad input with clear messages", () => {
    expect(() => computeOrderTotals([])).toThrow("Add at least one item");
    expect(() => computeOrderTotals([item(0, 100)])).toThrow("Quantity must be a whole number of 1 or more");
    expect(() => computeOrderTotals([item(1.5, 100)])).toThrow("Quantity must be a whole number of 1 or more");
    expect(() => computeOrderTotals([item(1, -1)])).toThrow("Price cannot be negative");
    expect(() => computeOrderTotals([item(1, 100)], -1)).toThrow("COD cannot be negative");
  });
});

it("lists the store-required categories", () => {
  expect(STORE_REQUIRED_CATEGORIES).toEqual(["cogs", "ads", "fulfilment_delivery", "return_charges", "payment_fees"]);
});
