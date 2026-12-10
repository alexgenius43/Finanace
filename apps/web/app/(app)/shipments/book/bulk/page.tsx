import Link from "next/link";
import { bookingFormData } from "@delta/db";
import { Card, CardBody, CardHeader, Field, Input, LinkButton, Notice, PageHeader, Textarea } from "@/components/ui";
import { ActionForm } from "@/components/action-form";
import { Button } from "@/components/ui";
import { getCtx } from "@/lib/session";
import { bookBulk } from "../actions";
import { ModeSelect, PickupSelect, ProductSelect, WeightInput } from "../booking-fields";

export const metadata = { title: "Bulk booking" };

const SAMPLE = `Example:\norder id,name,phone,address,city,cod,description
WA-2001,Ayesha Khan,0300-1234567,"House 12, Street 4, Gulberg",Lahore,2500,Wool shawl
WA-2002,Sara Ali,03211234567,"Flat 3, Block B, Gulshan-e-Iqbal",Karachi,4200,Customized jewellery set`;

export default async function BulkBooking() {
  const ctx = await getCtx("shipments:manage");
  const form = await bookingFormData(ctx);
  return (
    <>
      <PageHeader
        title="Bulk booking — Trax (Sonic)"
        description="Paste a CSV or copy rows straight from a spreadsheet. Check the rows first; nothing reaches Sonic until you tick the box and book."
        actions={<LinkButton href="/shipments/book" variant="outline" size="sm">Single booking</LinkButton>}
      />
      {!form.ok ? (
        <Notice tone="warning">{form.error}. <Link className="underline" href="/integrations">Open Integrations</Link></Notice>
      ) : (
        <Card>
          <CardHeader title="Parcels" description="First line is the header. Required: order id, name, phone, address, city, cod. Optional: description, quantity, weight, email, notes. Max 40 per run." />
          <CardBody>
            <ActionForm action={bookBulk} className="grid gap-4">
              <Field label="Rows" htmlFor="data"><Textarea id="data" name="data" rows={10} placeholder={SAMPLE} required /></Field>
              <p className="text-[13px] text-muted-foreground">Used when a row doesn&apos;t say otherwise:</p>
              <div className="grid gap-3 sm:grid-cols-5">
                <ProductSelect />
                <ModeSelect />
                <WeightInput />
                <PickupSelect pickups={form.pickups} />
                <Field label="Default description" htmlFor="description"><Input id="description" name="description" defaultValue="Shawl" /></Field>
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <Button type="submit" name="mode" value="check" variant="outline">Check rows</Button>
                <Button type="submit" name="mode" value="book">Book all rows with Sonic</Button>
                <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="confirm" /> I checked the rows — create real bookings</label>
              </div>
            </ActionForm>
          </CardBody>
        </Card>
      )}
    </>
  );
}
