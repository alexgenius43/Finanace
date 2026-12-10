"use server";

import { bookMany, bookOne, cancelBooking, TRAX_COURIER_ID, validateRows, type BookingInput } from "@delta/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { act, str, type ActionState } from "@/lib/action";
import { parseBulk } from "@/lib/booking-parse";

const int = (fd: FormData, k: string) => Number(str(fd, k));

export async function bookSingle(_: ActionState, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    if (str(fd, "courierId") !== TRAX_COURIER_ID) throw new Error("Only Trax (Sonic) can be booked from the app for now");
    const input: BookingInput = {
      orderRef: str(fd, "orderRef"),
      name: str(fd, "name"),
      phone: str(fd, "phone"),
      phone2: str(fd, "phone2") || undefined,
      email: str(fd, "email") || undefined,
      address: str(fd, "address"),
      city: str(fd, "city"),
      codRupees: str(fd, "cod") === "" ? NaN : Number(str(fd, "cod").replace(/,/g, "")),
      description: str(fd, "description"),
      quantity: int(fd, "quantity") || 1,
      weightKg: Number(str(fd, "weight")),
      productTypeId: int(fd, "productTypeId"),
      shippingModeId: int(fd, "shippingModeId"),
      pickupAddressId: int(fd, "pickupAddressId"),
      instructions: str(fd, "instructions") || undefined,
      openShipment: fd.get("openShipment") === "on",
    };
    const r = await bookOne(ctx, input);
    if (!r.ok) throw new Error(r.error);
    if (str(fd, "after") === "print") {
      revalidatePath("/shipments");
      revalidatePath("/shipments/book");
      redirect(`/api/shipments/${r.cn}/label`); // PDF opens in the browser viewer, which has Print
    }
    return `Booked — CN ${r.cn}`;
  }, ["/shipments", "/shipments/book"]);
}

export async function bookBulk(_: ActionState, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    const { rows, missing } = parseBulk(str(fd, "data"), {
      productTypeId: int(fd, "productTypeId"),
      shippingModeId: int(fd, "shippingModeId"),
      pickupAddressId: int(fd, "pickupAddressId"),
      weightKg: Number(str(fd, "weight")) || 0.5,
      description: str(fd, "description") || "Parcel",
    });
    if (missing.length) throw new Error(`Header row is missing columns for: ${missing.join(", ")}. Expected: order id, name, phone, address, city, cod (optional: description, quantity, weight, email, notes).`);
    if (!rows.length) throw new Error("Paste a header row and at least one parcel");
    const checks = await validateRows(ctx, rows);
    const bad = checks.filter((c) => c.error);
    if (str(fd, "mode") !== "book") {
      return `${checks.length - bad.length} of ${checks.length} rows are ready to book.` + (bad.length ? `\nFix these first:\n${bad.map((b) => `• ${b.orderRef || "(no order id)"}: ${b.error}`).join("\n")}` : "\nNothing was sent to Sonic.");
    }
    if (fd.get("confirm") !== "on") throw new Error("Tick the confirmation box to book. This creates real Sonic bookings.");
    if (bad.length) throw new Error(`${bad.length} row(s) are invalid, so nothing was booked. Click "Check rows" and fix them first:\n${bad.map((b) => `• ${b.orderRef || "(no order id)"}: ${b.error}`).join("\n")}`);
    const out = await bookMany(ctx, rows);
    const ok = out.filter((o) => o.ok);
    return `${ok.length} of ${out.length} booked.\n${out.map((o) => (o.ok ? `✓ ${o.orderRef} → CN ${o.cn}` : `✗ ${o.orderRef}: ${o.error}`)).join("\n")}`;
  }, ["/shipments", "/shipments/book"]);
}

export async function cancelTrax(_: ActionState, fd: FormData) {
  return act("shipments:manage", async (ctx) => {
    await cancelBooking(ctx, str(fd, "cn"));
    return "Cancelled at Sonic";
  }, ["/shipments", "/shipments/book"]);
}
