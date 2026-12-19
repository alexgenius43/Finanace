import { afterEach, describe, expect, it, vi } from "vitest";
import { TraxAdapter } from "../src/couriers/trax";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
afterEach(() => vi.unstubAllGlobals());

const track = (status: string) => ({
  status: 0,
  details: {
    tracking_number: "202202366397",
    order_id: "#1042",
    consignee: { name: "saltanat", phone_number_1: "0312-2222222", destination: "Karachi" },
    order_information: { amount: 1500 },
    tracking_history: [
      { date_time: "05/04/2022 12:44 PM", timestamp: 1649144698, status, status_reason: null },
      { date_time: "05/04/2022 12:50 PM", timestamp: 1649145000, status: "Payment - Processed", status_reason: null },
      { date_time: "31/03/2022 10:56 AM", timestamp: 1648706190, status: "Shipment - Booked", status_reason: null },
    ],
  },
});

describe("Trax / Sonic adapter", () => {
  it("sends the API key in Authorization and parses tracking (payment events ignored, prefix stripped)", async () => {
    const fetch = vi.fn().mockResolvedValue(json(track("Shipment - Out for Delivery")));
    vi.stubGlobal("fetch", fetch);
    const s = await new TraxAdapter({ apiKey: "KEY" }).fetchTracking("202202366397");
    expect(String(fetch.mock.calls[0]![0])).toBe("https://sonic.pk/api/shipment/track?tracking_number=202202366397&type=0");
    expect(fetch.mock.calls[0]![1].headers.authorization).toBe("KEY");
    expect(s).toMatchObject({ cn: "202202366397", providerStatus: "Out for Delivery", orderRef: "#1042", codMinor: 150_000, consignee: { city: "Karachi" } });
    expect(s.events.map((e) => e.providerStatus)).toEqual(["Booked", "Out for Delivery"]);
    expect(s.charges).toBeUndefined();
  });

  it("adds charges once delivered", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json(track("Shipment - Delivered")))
      .mockResolvedValueOnce(json({ status: 0, charges: { weight_charges: "250.00", fuel_surcharge: "32.50", cash_handling_charges: "15.00", gst: "36.73" } }));
    vi.stubGlobal("fetch", fetch);
    const s = await new TraxAdapter({ apiKey: "KEY", baseUrl: "https://app.sonic.pk/api/" }).fetchTracking("202202366397");
    expect(String(fetch.mock.calls[1]![0])).toBe("https://app.sonic.pk/api/shipment/charges?tracking_number=202202366397");
    expect(s.charges).toEqual({ freightMinor: 31_923, codFeeMinor: 1_500 });
  });

  it("webhook only trusts the CN and re-reads from the API", async () => {
    const fetch = vi.fn().mockResolvedValue(json(track("Shipment - Booked")));
    vi.stubGlobal("fetch", fetch);
    const a = new TraxAdapter({ apiKey: "KEY" });
    const r = await a.handleWebhook({ tracking_number: "202202366397", status: "Shipment-Delivered (spoofed)" });
    expect(r[0]!.providerStatus).toBe("Booked");
    await expect(a.handleWebhook({})).rejects.toThrow(/tracking_number/);
  });

  it("testConnection reports auth failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ message: "Unauthenticated." }, 401)));
    const r = await new TraxAdapter({ apiKey: "bad" }).testConnection();
    expect(r.ok).toBe(false);
  });
});

describe("Trax booking", () => {
  const req = { orderRef: "WA-1", consignee: { name: "Ayesha", phone: "03001234567", email: "a@b.pk", address: "House 1", cityId: 223 }, codRupees: 2500, weightKg: 0.5, description: "Shawl", quantity: 1, productTypeId: 1, shippingModeId: 1, pickupAddressId: 812868, pickupDate: "2026-12-07" };

  it("posts a Regular / COD / reimbursement booking once, with no retry, and reads the 'tracking number' key", async () => {
    const fetch = vi.fn().mockResolvedValue(json({ status: 0, message: "Shipment has been Booked!", "tracking number": "101101000405" }));
    vi.stubGlobal("fetch", fetch);
    const r = await new TraxAdapter({ apiKey: "KEY" }).book(req);
    expect(r.cn).toBe("101101000405");
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://sonic.pk/api/shipment/book");
    expect(init.method).toBe("POST");
    const body = new URLSearchParams(init.body);
    expect(Object.fromEntries(body)).toMatchObject({ service_type_id: "1", payment_mode_id: "1", charges_mode_id: "4", amount: "2500", order_id: "WA-1", consignee_city_id: "223", pickup_address_id: "812868", estimated_weight: "0.5" });
  });

  it("does not retry a 500 (a retry could double-book)", async () => {
    const fetch = vi.fn().mockResolvedValue(json({ message: "boom" }, 500));
    vi.stubGlobal("fetch", fetch);
    await expect(new TraxAdapter({ apiKey: "KEY" }).book(req)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("surfaces Sonic's validation errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ status: 1, message: "Error(s) in Input", errors: { order_id: ["Order ID has already been taken."] } })));
    await expect(new TraxAdapter({ apiKey: "KEY" }).book(req)).rejects.toThrow(/already been taken/);
  });
});

describe("Trax settlements and webhook validation", () => {
  it("webhookCns validates synchronously without calling the API", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const a = new TraxAdapter({ apiKey: "KEY" });
    expect(a.webhookCns([{ tracking_number: "202202366397" }, { tracking_number: "202202366397" }])).toEqual(["202202366397"]);
    expect(() => a.webhookCns({})).toThrow(/tracking_number/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("groups processed payments by payment_id into one settlement and skips unpaid CNs", async () => {
    const fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/payments")) {
        return json({
          status: 0,
          payments: {
            "111": [{ payment_status: "Processed", payment_date: "2026-12-10 11:10:47", payment_method: "IBFT", payment_type: "Delivered", payment_id: 5463 }],
            "222": [{ payment_status: "Processed", payment_date: "2026-12-10 11:10:47", payment_method: "IBFT", payment_type: "Returned", payment_id: 5463 }],
            "333": [{ payment_status: "Pending", payment_date: "", payment_method: "", payment_type: "Delivered", payment_id: 0 }],
          },
        });
      }
      return json({ status: 0, charges: { weight_charges: "200.00", fuel_surcharge: "20.00", cash_handling_charges: "10.00", gst: "30.00" } });
    });
    vi.stubGlobal("fetch", fetch);
    const r = await new TraxAdapter({ apiKey: "KEY" }).fetchSettlementsForCns(["111", "222", "333"], new Map([["111", 150_000], ["222", 90_000]]));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ reference: "SONIC-5463", date: "2026-12-10" });
    expect(r[0]!.lines).toEqual([
      { cn: "111", codMinor: 150_000, freightMinor: 25_000, codFeeMinor: 1_000, returnFeeMinor: 0 },
      { cn: "222", codMinor: 0, freightMinor: 25_000, codFeeMinor: 1_000, returnFeeMinor: 0 },
    ]);
    expect(r[0]!.netReceivedMinor).toBe(150_000 - 26_000 - 26_000);
  });
});

describe("Trax import by order id", () => {
  it("returns CNs for an order id and nothing when Sonic has none", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json({ status: 0, details: [{ tracking_number: 20222315751328 }, { tracking_number: "20222315751328" }] }))
      .mockResolvedValueOnce(json({ status: 1, message: "No shipment" }));
    vi.stubGlobal("fetch", fetch);
    const a = new TraxAdapter({ apiKey: "KEY" });
    expect(await a.findCnsByOrderId("1042")).toEqual(["20222315751328"]);
    expect(String(fetch.mock.calls[0]![0])).toBe("https://sonic.pk/api/shipment/status/order_id?order_id=1042&type=0");
    expect(await a.findCnsByOrderId("9999")).toEqual([]);
  });
});
