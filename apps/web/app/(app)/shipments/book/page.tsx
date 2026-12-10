import Link from "next/link";
import { TRAX_PRODUCT_TYPES, TRAX_SHIPPING_MODES } from "@delta/integrations";
import { bookingFormData, getDb, ORG_ID, recentBookings, TRAX_COURIER_ID } from "@delta/db";
import { Badge, Card, CardHeader, Empty, Field, Input, LinkButton, Notice, PageHeader, Select, Table, Td, Textarea, Th } from "@/components/ui";
import { ActionForm, Submit } from "@/components/action-form";
import { getCtx } from "@/lib/session";
import { dt, pkr } from "@/lib/utils";
import { bookSingle, cancelTrax } from "./actions";
import { BookingForm } from "./booking-form";

export const metadata = { title: "Book a shipment" };

export default async function BookShipment() {
  const ctx = await getCtx("shipments:manage");
  const [form, recent, carriers] = await Promise.all([bookingFormData(ctx), recentBookings(ctx), getDb().then((db) => db.collection("couriers").find({ orgId: ORG_ID }).toArray())]);
  return (
    <>
      <PageHeader
        title="Book a shipment"
        description="Create a shipment, choose the carrier and service details, then enter the pickup and delivery addresses."
        actions={<LinkButton href="/shipments/book/bulk" variant="outline" size="sm">Bulk booking</LinkButton>}
      />
      {!form.ok ? (
        <Notice tone="warning">{form.error}. <Link className="underline" href="/integrations">Open Integrations</Link></Notice>
      ) : (
        <BookingForm
          carriers={carriers.map((c) => ({ id: String(c._id), label: c.label, bookable: String(c._id) === TRAX_COURIER_ID }))}
          cities={form.cities.filter((c) => (c.delivery["Regular"] ?? []).length).map((c) => c.name)}
          pickups={form.pickups}
          modes={TRAX_SHIPPING_MODES}
          productTypes={TRAX_PRODUCT_TYPES}
        />
      )}

      <Card className="mt-4">
        <CardHeader title="Recent bookings from this app" />
        <Table>
          <thead><tr><Th>When</Th><Th>Order</Th><Th>CN</Th><Th>Customer</Th><Th align="right">COD</Th><Th>Status</Th><Th>{""}</Th></tr></thead>
          <tbody>
            {recent.map((b) => (
              <tr key={b._id}>
                <Td>{dt(b.createdAt)}</Td>
                <Td mono>{b.orderRef}</Td>
                <Td mono>{b.cn ?? "—"}</Td>
                <Td>{b.input.name}<div className="text-xs text-muted-foreground">{b.input.city}</div></Td>
                <Td align="right">{pkr(Math.round(b.input.codRupees * 100))}</Td>
                <Td><Badge tone={b.status === "booked" ? "positive" : b.status === "failed" ? "negative" : b.status === "pending" ? "warning" : "neutral"}>{b.status}</Badge>{b.error ? <div className="max-w-64 text-xs text-negative">{b.error}</div> : null}</Td>
                <Td>
                  {b.status === "booked" && b.cn ? (
                    <div className="flex items-center gap-3">
                      <a className="text-[13px] text-primary hover:underline" href={`/api/shipments/${b.cn}/label`} target="_blank" rel="noreferrer">Label</a>
                      <ActionForm action={cancelTrax} confirm={`Cancel CN ${b.cn} at Sonic?`}><input type="hidden" name="cn" value={b.cn} /><Submit size="xs" variant="ghost">Cancel</Submit></ActionForm>
                    </div>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {recent.length === 0 ? <Empty title="No bookings yet">Parcels you book here appear in this list and on the Shipments page.</Empty> : null}
      </Card>
    </>
  );
}
