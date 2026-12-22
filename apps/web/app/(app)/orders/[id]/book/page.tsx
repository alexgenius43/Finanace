import Link from "next/link";
import { notFound } from "next/navigation";
import { bookingFormData, getDb, ORG_ID } from "@delta/db";
import { ActionForm, Submit } from "@/components/action-form";
import { Card, Field, Input, Notice, PageHeader, Textarea } from "@/components/ui";
import { getCtx } from "@/lib/session";
import { pkr } from "@/lib/utils";
import { ModeSelect, PickupSelect, ProductSelect, WeightInput } from "../../../shipments/book/booking-fields";
import { bookOrder } from "../../actions";

export const metadata = { title: "Book order" };

export default async function BookOrder({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getCtx("shipments:manage");
  const o = await (await getDb()).collection("orders").findOne({ _id: id as never, orgId: ORG_ID, source: "manual" });
  if (!o) notFound();
  const form = await bookingFormData(ctx);
  const blocked = o.status === "cancelled" ? "This order is cancelled." : o.shipmentId ? "This order is already booked." : null;
  return (
    <>
      <PageHeader title={`Book ${o.name} with Trax`} description={`${o.customer?.name} · ${o.customer?.city} · COD ${pkr(o.totalMinor)}`} />
      {blocked ? <Notice tone="warning">{blocked} <Link className="underline" href={`/orders/${id}`}>Back to the order</Link></Notice> : !form.ok ? (
        <Notice tone="warning">{form.error}. <Link className="underline" href="/integrations">Open Integrations</Link></Notice>
      ) : (
        <Card className="p-4 sm:p-5">
          <ActionForm action={bookOrder} className="grid gap-3" confirm="Create this booking with Sonic now? This books a real parcel.">
            <input type="hidden" name="id" value={id} />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <PickupSelect pickups={form.pickups} />
              <ModeSelect />
              <ProductSelect />
              <WeightInput />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Customer email (optional)" htmlFor="email" hint="Sonic needs one; the pickup address email is used if empty."><Input id="email" name="email" type="email" /></Field>
              <Field label="Instructions (optional)" htmlFor="instructions"><Textarea id="instructions" name="instructions" rows={2} /></Field>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="openShipment" className="size-4" /> Open shipment (customer may inspect)</label>
            <div className="flex flex-wrap gap-2">
              <Submit name="after" value="save">Book</Submit>
              <Submit name="after" value="print" variant="outline">Book &amp; print label</Submit>
            </div>
          </ActionForm>
        </Card>
      )}
    </>
  );
}
