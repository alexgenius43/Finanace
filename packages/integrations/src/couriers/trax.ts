import type { BookingRequest, BookingResult, CourierAdapter, Result, SettlementIn, ShipmentSnapshot } from "../types";
import { CircuitBreaker, httpJson, rupeesToMinor } from "../http";

/**
 * Trax "Sonic" merchant API v2.0 (source: "API Document - SONIC Version 2.0.pdf", 18 Apr 2022).
 *   Live https://sonic.pk/api   Testing https://app.sonic.pk/api
 *   Auth: the account's API key (portal → company name → Profile → API Key) in the `Authorization` header.
 *   Every response is { status: 0, message, ... } — status 0 means success.
 *
 * Tracking uses `type=0` (shipper view: includes COD amount, consignee phone, weight and payment statuses).
 * Webhooks are unsigned, so a webhook is only a hint: we re-fetch the CN from the API and trust that.
 */
export interface TraxCredentials {
  apiKey: string;
  baseUrl?: string;
}

type TrackResponse = {
  status: number;
  message?: string;
  details?: {
    tracking_number: string;
    order_id: string | null;
    consignee?: { name?: string; phone_number_1?: string | null; destination?: string };
    pickup?: { origin?: string };
    order_information?: { amount?: number | string; items?: { order_id?: string | null }[] };
    tracking_history?: { date_time: string; timestamp?: number; status: string; status_reason?: string | null }[];
  };
};
type ChargesResponse = { status: number; charges?: { weight_charges?: string; fuel_surcharge?: string; cash_handling_charges?: string; gst?: string; total_charges?: string; net_payable?: string } };

export interface TraxCity { id: number; name: string; pickup: boolean; delivery: Record<string, string[]> }
export interface TraxPickupAddress { id: number; person: string; phone: string; email: string; address: string; city: string; cityId: number }

/** Appendix C (shipping modes) and B (product types) of the Sonic API document. */
export const TRAX_SHIPPING_MODES: Record<number, string> = { 1: "Rush", 2: "Saver Plus", 3: "Swift", 4: "Same-day" };
export const TRAX_PRODUCT_TYPES: Record<number, string> = {
  1: "Apparel", 2: "Automotive Parts", 3: "Accessories", 4: "Personal Electronics", 5: "Electronics Accessories", 6: "Gadgets", 7: "Jewellery", 8: "Cosmetics",
  9: "Stationery", 10: "Handicrafts", 11: "Home-made Items", 12: "Footwear", 13: "Watches", 14: "Leather Items", 15: "Organic and Health Products",
  16: "Appliances and Consumer Electronics", 17: "Home Decor and Interior Items", 18: "Toys", 19: "Pet Supplies", 20: "Athletics and Fitness Items",
  21: "Vouchers and Coupons", 22: "Marketplace", 23: "Documents and Letters", 24: "Other",
};

const citiesCache = new Map<string, { at: number; cities: TraxCity[] }>();

export class TraxAdapter implements CourierAdapter {
  provider = "trax" as const;
  private breaker = new CircuitBreaker();
  constructor(private c: TraxCredentials) {}
  private get base() {
    return (this.c.baseUrl || "https://sonic.pk/api").replace(/\/$/, "");
  }

  private async get<T extends { status: number; message?: string }>(path: string, params: Record<string, string> = {}): Promise<T> {
    const q = new URLSearchParams(params).toString();
    const r = await this.breaker.run(() => httpJson<T>(`${this.base}${path}${q ? `?${q}` : ""}`, { headers: { authorization: this.c.apiKey.trim(), accept: "application/json" }, retries: 1 }));
    return r;
  }

  async testConnection() {
    try {
      const r = await this.get<{ status: number; message?: string; cities?: unknown[] }>("/cities");
      if (r.status !== 0) return { ok: false as const, error: r.message ?? "Rejected by Sonic" };
      return { ok: true as const, message: `Authenticated with Sonic (${r.cities?.length ?? 0} cities)` };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  }

  /** One tracking call per CN (the API has no batch endpoint). Unknown CNs are skipped, not fatal. */
  async fetchTrackingBatch(cns: string[]): Promise<ShipmentSnapshot[]> {
    const out: ShipmentSnapshot[] = [];
    for (const cn of cns) {
      try {
        out.push(await this.fetchTracking(cn));
      } catch (e) {
        if (!/not found|no shipment|invalid/i.test((e as Error).message) && !/HTTP 4(04|22)/.test((e as Error).message)) throw e;
      }
    }
    return out;
  }

  async fetchTracking(cn: string): Promise<ShipmentSnapshot> {
    const r = await this.get<TrackResponse>("/shipment/track", { tracking_number: cn, type: "0" });
    if (r.status !== 0 || !r.details) throw new Error(`CN ${cn} not found: ${r.message ?? "no details"}`);
    const d = r.details;
    const events = (d.tracking_history ?? [])
      .filter((h) => !NON_SHIPMENT.test(h.status))
      .map((h) => ({ providerStatus: cleanStatus(h.status), at: traxDate(h), location: h.status_reason ?? undefined, raw: h }))
      .sort((a, b) => a.at.localeCompare(b.at));
    const latest = events[events.length - 1];
    const snap: ShipmentSnapshot = {
      cn: String(d.tracking_number ?? cn),
      providerStatus: latest?.providerStatus ?? "Booked",
      orderRef: d.order_id ?? d.order_information?.items?.find((i) => i.order_id)?.order_id ?? null,
      codMinor: rupeesToMinor(d.order_information?.amount),
      bookedAt: events[0]?.at,
      consignee: { name: d.consignee?.name, phone: d.consignee?.phone_number_1 ?? undefined, city: d.consignee?.destination },
      events,
      raw: d,
    };
    // Charges are only final once the parcel is delivered or returned.
    if (/deliver(ed)?$|return/i.test(snap.providerStatus) && !/unsuccessful|out for/i.test(snap.providerStatus)) {
      try {
        snap.charges = await this.fetchCharges(snap.cn);
      } catch {
        /* charges arrive later via the next poll or the Final Charges webhook */
      }
    }
    return snap;
  }

  /** GET /shipment/charges → freight (weight + fuel + GST) and the COD handling fee, in minor units. */
  async fetchCharges(cn: string) {
    const r = await this.get<ChargesResponse>("/shipment/charges", { tracking_number: cn });
    if (r.status !== 0 || !r.charges) throw new Error(`No charges for ${cn}`);
    const c = r.charges;
    return { freightMinor: rupeesToMinor(c.weight_charges) + rupeesToMinor(c.fuel_surcharge) + rupeesToMinor(c.gst), codFeeMinor: rupeesToMinor(c.cash_handling_charges) };
  }

  /** GET /cities (≈3,900 rows) cached for an hour per account. */
  async fetchCities(): Promise<TraxCity[]> {
    const key = `${this.base}|${this.c.apiKey}`;
    const hit = citiesCache.get(key);
    if (hit && Date.now() - hit.at < 3_600_000) return hit.cities;
    const r = await this.get<{ status: number; message?: string; cities?: TraxCity[] }>("/cities");
    if (r.status !== 0 || !r.cities) throw new Error(`Sonic cities: ${r.message ?? "failed"}`);
    const cities = r.cities.map((c) => ({ id: c.id, name: c.name, pickup: !!c.pickup, delivery: c.delivery ?? {} }));
    citiesCache.set(key, { at: Date.now(), cities });
    return cities;
  }

  /** GET /pickup_addresses */
  async fetchPickupAddresses(): Promise<TraxPickupAddress[]> {
    const r = await this.get<{ status: number; message?: string; pickup_addresses?: { id: number; person_of_contact: string; phone_number: string; email_address?: string; Email_address?: string; address: string; status: number; city: { id: number; name: string } }[] }>("/pickup_addresses");
    if (r.status !== 0) throw new Error(`Sonic pickup addresses: ${r.message ?? "failed"}`);
    return (r.pickup_addresses ?? []).filter((a) => a.status === 1).map((a) => ({ id: a.id, person: a.person_of_contact, phone: a.phone_number, email: a.email_address ?? a.Email_address ?? "", address: a.address, city: a.city?.name, cityId: a.city?.id }));
  }

  /**
   * POST /shipment/book — Regular service, COD, charges deducted from COD (charges_mode_id 4, Reimbursement account).
   * Sonic enforces order_id uniqueness per shipper, which is our backstop against double-booking.
   * No automatic retry: a timeout after Sonic accepted the booking would otherwise create a duplicate.
   */
  async book(req: BookingRequest): Promise<BookingResult> {
    const b = new URLSearchParams({
      service_type_id: "1",
      pickup_address_id: String(req.pickupAddressId),
      information_display: "0",
      consignee_city_id: String(req.consignee.cityId),
      consignee_name: req.consignee.name,
      consignee_address: req.consignee.address,
      consignee_phone_number_1: req.consignee.phone,
      consignee_email_address: req.consignee.email,
      order_id: req.orderRef,
      item_product_type_id: String(req.productTypeId),
      item_description: req.description,
      item_quantity: String(req.quantity),
      item_insurance: "0",
      pickup_date: req.pickupDate,
      estimated_weight: String(req.weightKg),
      shipping_mode_id: String(req.shippingModeId),
      amount: String(Math.round(req.codRupees)),
      payment_mode_id: "1",
      charges_mode_id: "4",
    });
    if (req.consignee.phone2) b.set("consignee_phone_number_2", req.consignee.phone2);
    if (req.instructions) b.set("special_instructions", req.instructions);
    if (req.openShipment) b.set("open_shipment", "1");
    const r = await this.breaker.run(() =>
      httpJson<Record<string, unknown> & { status: number; message?: string; errors?: Record<string, string[]> }>(`${this.base}/shipment/book`, {
        method: "POST",
        headers: { authorization: this.c.apiKey.trim(), accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        body: b.toString(),
        retries: 0,
        timeoutMs: 40_000,
      }),
    );
    if (r.status !== 0) {
      const detail = r.errors ? Object.values(r.errors).flat().join(" ") : "";
      throw new Error(`Sonic rejected the booking: ${detail || r.message || "unknown error"}`);
    }
    // The documented key really is "tracking number" (with a space).
    const cn = String(r["tracking number"] ?? r["tracking_number"] ?? r["tracking_no"] ?? "").replace(/\D/g, "");
    if (!cn) throw new Error(`Sonic accepted the booking but returned no tracking number (${r.message ?? ""}). Check the Sonic portal before retrying.`);
    return { cn, raw: r };
  }

  /** POST /shipment/cancel */
  async cancelBooking(cn: string): Promise<Result> {
    try {
      const r = await this.breaker.run(() =>
        httpJson<{ status: number; message?: string; errors?: Record<string, string[]> }>(`${this.base}/shipment/cancel`, {
          method: "POST",
          headers: { authorization: this.c.apiKey.trim(), accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ tracking_number: cn }).toString(),
          retries: 0,
        }),
      );
      return r.status === 0 ? { ok: true, message: r.message } : { ok: false, error: r.errors ? Object.values(r.errors).flat().join(" ") : (r.message ?? "Sonic refused to cancel") };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /** GET /shipment/air_waybill — type 1 = PDF, 0 = JPEG. Returns the raw file. */
  async fetchAirWaybill(cn: string, type: 0 | 1 = 1): Promise<{ contentType: string; body: ArrayBuffer }> {
    const res = await fetch(`${this.base}/shipment/air_waybill?${new URLSearchParams({ tracking_number: cn, type: String(type) })}`, { headers: { authorization: this.c.apiKey.trim() } });
    if (!res.ok) throw new Error(`Sonic air waybill: HTTP ${res.status}`);
    return { contentType: res.headers.get("content-type") ?? "application/octet-stream", body: await res.arrayBuffer() };
  }

  /** GET /shipment/status/order_id — Sonic has no list-by-date endpoint, so old bookings are found by the order id they were booked with. */
  async findCnsByOrderId(orderId: string): Promise<string[]> {
    try {
      const r = await this.get<{ status: number; details?: { tracking_number: string | number }[] }>("/shipment/status/order_id", { order_id: orderId, type: "0" });
      if (r.status !== 0) return [];
      return [...new Set((r.details ?? []).map((d) => String(d.tracking_number ?? "").replace(/\D/g, "")).filter(Boolean))];
    } catch (e) {
      if (/HTTP 4(04|22)/.test((e as Error).message)) return [];
      throw e;
    }
  }

  /** GET /shipment/payment_status */
  async fetchPaymentStatus(cn: string) {
    const r = await this.get<{ status: number; current_payment_status?: string }>("/shipment/payment_status", { tracking_number: cn });
    return r.current_payment_status ?? null;
  }

  /** GET /payments?tracking_number[]=… — payment id/date/method per CN. */
  async fetchPayments(cns: string[]) {
    const q = new URLSearchParams();
    for (const cn of cns) q.append("tracking_number[]", cn);
    const r = await this.breaker.run(() => httpJson<{ status: number; payments?: Record<string, { payment_status: string; payment_date: string; payment_method: string; payment_type: string; payment_id: number }[]> }>(`${this.base}/payments?${q}`, { headers: { authorization: this.c.apiKey.trim() }, retries: 1 }));
    return r.payments ?? {};
  }

  /**
   * Webhooks (shipment status / payment status / initial & final charges) are unsigned and carry
   * { tracking_number, status, date_time, ... }. We only take the CN from the payload and re-read it from the API.
   */
  async handleWebhook(body: unknown): Promise<ShipmentSnapshot[]> {
    return this.fetchTrackingBatch(this.webhookCns(body));
  }

  /** The CNs a webhook names (validated up front so the route can answer before any API call). */
  webhookCns(body: unknown): string[] {
    const items = Array.isArray(body) ? body : [body];
    const cns = [...new Set(items.map((b) => String((b as { tracking_number?: unknown })?.tracking_number ?? "").replace(/\D/g, "")).filter(Boolean))];
    if (!cns.length) throw Object.assign(new Error("Bad request: missing tracking_number"), { status: 400 });
    if (cns.length > 20) throw Object.assign(new Error("Bad request: too many tracking numbers"), { status: 400 });
    return cns;
  }

  /**
   * Settlements from /payments: CNs with a processed payment are grouped by payment_id into one settlement each.
   * The API does not return the COD amount, so the caller supplies what we booked (rupees→minor already).
   */
  async fetchSettlementsForCns(cns: string[], codByCn: Map<string, number> = new Map()): Promise<SettlementIn[]> {
    const by = new Map<string, SettlementIn>();
    for (let i = 0; i < cns.length; i += 50) {
      const payments = await this.fetchPayments(cns.slice(i, i + 50));
      for (const [cn, list] of Object.entries(payments)) {
        const p = [...list].reverse().find((x) => /processed/i.test(x.payment_status) && x.payment_id);
        if (!p) continue;
        let charges: { freightMinor: number; codFeeMinor: number };
        try {
          charges = await this.fetchCharges(cn);
        } catch {
          continue; // charges not final yet: try again on the next poll
        }
        const ref = `SONIC-${p.payment_id}`;
        const s = by.get(ref) ?? { reference: ref, date: (p.payment_date ?? "").slice(0, 10), lines: [], netReceivedMinor: 0 };
        const returned = /return/i.test(p.payment_type ?? "");
        const line = { cn, codMinor: returned ? 0 : (codByCn.get(cn) ?? 0), freightMinor: charges.freightMinor, codFeeMinor: charges.codFeeMinor, returnFeeMinor: 0 };
        s.lines.push(line);
        s.netReceivedMinor += line.codMinor - line.freightMinor - line.codFeeMinor;
        by.set(ref, s);
      }
    }
    return [...by.values()];
  }
}

/** Weight and payment events are shipper-only noise for status purposes. */
const NON_SHIPMENT = /^(payment|weight)\b/i;
/** "Shipment - Out for Delivery" → "Out for Delivery" so the status mapping stays readable. */
const cleanStatus = (s: string) => s.replace(/^\s*shipment\s*-\s*/i, "").trim();

function traxDate(h: { date_time: string; timestamp?: number }): string {
  if (h.timestamp) return new Date(h.timestamp * 1000).toISOString();
  const m = /^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec(h.date_time ?? "");
  if (!m) return new Date().toISOString();
  let hh = Number(m[4]);
  if (m[6]?.toUpperCase() === "PM" && hh < 12) hh += 12;
  if (m[6]?.toUpperCase() === "AM" && hh === 12) hh = 0;
  const d = new Date(`${m[3]}-${m[2]}-${m[1]}T${String(hh).padStart(2, "0")}:${m[5]}:00+05:00`);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}
