"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { Loader2 } from "lucide-react";
import type { TraxPickupAddress } from "@delta/integrations";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/lib/utils";
import { bookSingle } from "./actions";

type Carrier = { id: string; label: string; bookable: boolean };

function Panel({ step, title, children, className }: { step: string; title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border bg-card", className)}>
      <header className="flex items-center gap-2 border-b px-4 py-3 sm:px-5">
        <span className="grid size-5 place-items-center rounded-full bg-primary-soft text-[11px] font-semibold text-primary">{step}</span>
        <h2 className="text-sm font-semibold">{title}</h2>
      </header>
      <div className="grid gap-3 p-4 sm:p-5">{children}</div>
    </section>
  );
}

function SubmitBtn({ value, variant, children }: { value: "save" | "print"; variant?: "outline"; children: React.ReactNode }) {
  const { pending, data } = useFormStatus();
  const mine = pending && data?.get("after") === value;
  return (
    <Button type="submit" name="after" value={value} variant={variant} disabled={pending} aria-busy={mine}>
      {mine ? <Loader2 className="animate-spin" aria-hidden /> : null}
      {children}
    </Button>
  );
}

export function BookingForm({ carriers, cities, pickups, modes, productTypes }: { carriers: Carrier[]; cities: string[]; pickups: TraxPickupAddress[]; modes: Record<number, string>; productTypes: Record<number, string> }) {
  const [state, action] = useActionState(bookSingle, null);
  const ref = useRef<HTMLFormElement>(null);
  const [pickupId, setPickupId] = useState(String(pickups[0]?.id ?? ""));
  const pickup = pickups.find((p) => String(p.id) === pickupId);
  useEffect(() => {
    if (state?.ok) ref.current?.reset();
  }, [state]);

  return (
    <form ref={ref} action={action} className="grid gap-4" onSubmit={(e) => { if (!window.confirm("Create this booking with the courier now?")) e.preventDefault(); }}>
      {/* 1 — Carrier */}
      <Panel step="1" title="Carrier">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Carrier" htmlFor="courierId" hint="Couriers marked “soon” can't be booked from the app yet.">
            <Select id="courierId" name="courierId" defaultValue={carriers.find((c) => c.bookable)?.id}>
              {carriers.map((c) => <option key={c.id} value={c.id} disabled={!c.bookable}>{c.label}{c.bookable ? "" : " — soon"}</option>)}
            </Select>
          </Field>
        </div>
      </Panel>

      {/* 2 — Type */}
      <Panel step="2" title="Shipment type">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Service" htmlFor="service"><Select id="service" name="service" defaultValue="regular"><option value="regular">Regular (COD)</option></Select></Field>
          <Field label="Shipping mode" htmlFor="shippingModeId"><Select id="shippingModeId" name="shippingModeId" defaultValue="1">{Object.entries(modes).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Order reference" htmlFor="orderRef" hint="Unique, e.g. WA-1042"><Input id="orderRef" name="orderRef" required maxLength={100} /></Field>
          <Field label="COD amount (PKR)" htmlFor="cod" hint="Whole rupees; 0 if prepaid"><Input id="cod" name="cod" inputMode="numeric" required /></Field>
          <Field label="Item description" htmlFor="description" className="lg:col-span-2"><Input id="description" name="description" defaultValue="Shawl" required maxLength={190} /></Field>
          <Field label="Product type" htmlFor="productTypeId"><Select id="productTypeId" name="productTypeId" defaultValue="1">{Object.entries(productTypes).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Qty" htmlFor="quantity"><Input id="quantity" name="quantity" type="number" min="1" defaultValue="1" required /></Field>
            <Field label="Weight (kg)" htmlFor="weight"><Input id="weight" name="weight" type="number" step="0.05" min="0.05" max="50" defaultValue="0.5" required /></Field>
          </div>
        </div>
      </Panel>

      {/* 3 — Ship from | Ship to: two equal columns */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Panel step="3" title="Ship from" className="h-full">
          <Field label="Pickup address" htmlFor="pickupAddressId">
            <Select id="pickupAddressId" name="pickupAddressId" value={pickupId} onChange={(e) => setPickupId(e.target.value)}>
              {pickups.map((p) => <option key={p.id} value={p.id}>{p.city} — {p.address}</option>)}
            </Select>
          </Field>
          {pickup ? (
            <dl className="grid gap-2 rounded-md bg-muted/50 p-3 text-[13px]">
              <div><dt className="text-xs text-muted-foreground">Contact</dt><dd>{pickup.person}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Phone</dt><dd>{pickup.phone}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Email</dt><dd className="break-all">{pickup.email || "—"}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Address</dt><dd>{pickup.address}, {pickup.city}</dd></div>
            </dl>
          ) : null}
        </Panel>

        <Panel step="4" title="Ship to" className="h-full">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Customer name" htmlFor="name"><Input id="name" name="name" required maxLength={100} /></Field>
            <Field label="Phone" htmlFor="phone" hint="03XX-XXXXXXX"><Input id="phone" name="phone" inputMode="tel" required /></Field>
            <Field label="Alternate phone" htmlFor="phone2"><Input id="phone2" name="phone2" inputMode="tel" /></Field>
            <Field label="Email" htmlFor="email" hint="Optional — blank uses the pickup email"><Input id="email" name="email" type="email" /></Field>
            <Field label="City" htmlFor="city" hint="Pick from the courier's list" className="sm:col-span-2">
              <Input id="city" name="city" list="trax-cities" required autoComplete="off" />
              <datalist id="trax-cities">{cities.map((c) => <option key={c} value={c} />)}</datalist>
            </Field>
          </div>
          <Field label="Delivery address" htmlFor="address"><Textarea id="address" name="address" rows={2} required maxLength={190} className="font-sans" /></Field>
          <Field label="Special instructions" htmlFor="instructions"><Input id="instructions" name="instructions" maxLength={250} /></Field>
          <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="openShipment" /> Customer may open the parcel</label>
        </Panel>
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitBtn value="save">Save</SubmitBtn>
        <SubmitBtn value="print" variant="outline">Save &amp; print</SubmitBtn>
        <p aria-live="polite" className={cn("text-sm empty:hidden", state?.ok ? "text-positive" : "text-negative")}>{state ? (state.ok ? state.message : state.error) : ""}</p>
      </div>
    </form>
  );
}
