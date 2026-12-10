import { applyMapping, guessMapping, parseCsv, toCsv } from "@delta/core";
import type { BookingInput } from "@delta/db";

const TARGETS: Record<string, string[]> = {
  orderRef: ["order id", "order no", "order number", "order ref", "reference", "order"],
  name: ["name", "customer name", "consignee name", "consignee", "customer"],
  phone: ["phone", "mobile", "contact", "phone number", "whatsapp"],
  phone2: ["phone 2", "alternate phone", "phone2", "alt phone"],
  email: ["email", "email address"],
  address: ["address", "delivery address", "consignee address"],
  city: ["city", "destination", "destination city"],
  cod: ["cod", "cod amount", "amount", "collect amount", "price", "total"],
  description: ["description", "item", "items", "product", "item description"],
  quantity: ["quantity", "qty"],
  weight: ["weight", "weight kg", "kg"],
  instructions: ["instructions", "notes", "remarks", "special instructions"],
};

export interface BookingDefaults {
  productTypeId: number;
  shippingModeId: number;
  pickupAddressId: number;
  weightKg: number;
  description: string;
}

/** Parse pasted CSV or spreadsheet (tab-separated) text into booking inputs. First line must be the header. */
export function parseBulk(text: string, d: BookingDefaults): { rows: BookingInput[]; missing: string[] } {
  let t = text.trim();
  if (!t) return { rows: [], missing: [] };
  const first = t.split(/\r?\n/, 1)[0]!;
  if (first.includes("\t")) t = toCsv(t.split(/\r?\n/).map((l) => l.split("\t").map((c) => c.trim())));
  const { headers, rows } = parseCsv(t);
  const mapping = guessMapping(headers, TARGETS);
  const missing = ["orderRef", "name", "phone", "address", "city", "cod"].filter((k) => !mapping[k]);
  const mapped = applyMapping(rows, mapping);
  const num = (v: string | undefined) => (v && v.trim() ? Number(v.replace(/[^\d.]/g, "")) : NaN);
  return {
    missing,
    rows: mapped
      .filter((r) => Object.values(r).some((v) => v.trim()))
      .map((r) => ({
        orderRef: r.orderRef ?? "",
        name: r.name ?? "",
        phone: r.phone ?? "",
        phone2: r.phone2 || undefined,
        email: r.email || undefined,
        address: r.address ?? "",
        city: r.city ?? "",
        codRupees: num(r.cod),
        description: r.description?.trim() || d.description,
        quantity: r.quantity?.trim() ? Number(r.quantity) : 1,
        weightKg: r.weight?.trim() ? Number(r.weight) : d.weightKg,
        productTypeId: d.productTypeId,
        shippingModeId: d.shippingModeId,
        pickupAddressId: d.pickupAddressId,
        instructions: r.instructions || undefined,
      })),
  };
}
