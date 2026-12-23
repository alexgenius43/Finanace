import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb, listStoreNames, ORG_ID } from "@delta/db";
import { ActionForm, Submit } from "@/components/action-form";
import { Badge, Card, CardHeader, Field, Input, LinkButton, Notice, PageHeader, StatusBadge, Table, Td, Th } from "@/components/ui";
import { getCtx } from "@/lib/session";
import { day, pkr } from "@/lib/utils";
import { cancelOrder, removeOrder } from "../actions";
import { DeleteDialog } from "@/components/row-actions";
import { OrderForm } from "../order-form";

export const metadata = { title: "Order" };

export default async function OrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getCtx("orders:view");
  const db = await getDb();
  const o = await db.collection("orders").findOne({ _id: id as never, orgId: ORG_ID });
  if (!o) notFound();
  const [store, ship, stores, stock] = await Promise.all([
    db.collection("stores").findOne({ _id: o.storeId as never }),
    db.collection("shipments").findOne({ orgId: ORG_ID, orderId: id }),
    listStoreNames(ctx),
    db.collection("stock_items").find({ orgId: ORG_ID }).sort({ sku: 1 }).toArray(),
  ]);
  const manual = o.source === "manual";
  const canManage = ctx.permissions.includes("*") || ctx.permissions.includes("shipments:manage");
  const editable = manual && canManage && !o.shipmentId && o.status !== "cancelled";
  const items = (o.lineItems ?? []) as { sku?: string; title: string; quantity: number; priceMinor: number; unitCostMinor?: number }[];
  return (
    <>
      <PageHeader
        title={`Order ${o.name}`}
        description={`${store?.name ?? o.storeId ?? "No store"} · ${day(o.createdAt)}`}
        actions={
          <div className="flex items-center gap-2">
            {editable ? <LinkButton href={`/orders/${id}/book`} size="sm">Book Trax &amp; print label</LinkButton> : ship ? <LinkButton href={`/api/shipments/${ship.cn}/label`} size="sm" variant="outline">Print label</LinkButton> : null}
            {canManage ? (
              <DeleteDialog
                title={`Delete order ${o.name}?`}
                description={`${ship ? `Shipment ${ship.cn} stays and goes back to the matching queue. ` : ""}${manual || o.source === "courier" ? "" : "Shopify sync may bring this order back while the store sync is on. "}This cannot be undone.`}
                action={removeOrder}
                id={id}
                reason={{}}
                extra={<input type="hidden" name="back" value="1" />}
              />
            ) : null}
          </div>
        }
      />
      {o.status === "cancelled" ? <Notice tone="warning">Cancelled{o.cancelReason ? `: ${o.cancelReason}` : ""}</Notice> : null}
      <Card className="mt-4">
        <CardHeader title="Items" />
        <Table>
          <thead><tr><Th>SKU</Th><Th>Title</Th><Th align="right">Qty</Th><Th align="right">Price</Th><Th align="right">Unit cost</Th></tr></thead>
          <tbody>
            {items.map((it, i) => (
              <tr key={i}><Td mono>{it.sku ?? "—"}</Td><Td>{it.title}</Td><Td align="right">{it.quantity}</Td><Td align="right">{pkr(it.priceMinor)}</Td><Td align="right">{it.unitCostMinor != null ? pkr(it.unitCostMinor) : <span className="text-xs text-muted-foreground">not in Stock (estimated)</span>}</Td></tr>
            ))}
          </tbody>
        </Table>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
          <span>Total COD <b>{pkr(o.totalMinor)}</b></span>
          {manual ? <Badge>Manual</Badge> : o.source === "courier" ? <Badge>Created from courier shipment</Badge> : null}
          {ship ? <span>Shipment <Link className="font-mono text-primary hover:underline" href={`/shipments?q=${ship.cn}`}>{ship.cn}</Link> <StatusBadge status={ship.normalizedStatus} /></span> : <span className="text-muted-foreground">No shipment yet</span>}
        </div>
      </Card>
      {editable ? (
        <>
          <Card className="mt-4 p-4 sm:p-5">
            <h3 className="mb-3 text-sm font-semibold">Edit order</h3>
            <OrderForm
              stores={stores.map((s) => s.name)}
              stock={stock.map((s) => ({ sku: String(s.sku), title: String(s.title ?? s.sku) }))}
              initial={{
                id, storeName: String(store?.name ?? ""), name: o.customer?.name ?? "", phone: o.customer?.phone ?? "", address: o.customer?.address ?? "", city: o.customer?.city ?? "", note: o.note ?? "",
                codPkr: o.discountsMinor > 0 ? String(o.totalMinor / 100) : "",
                items: items.map((it) => ({ sku: it.sku ?? "", title: it.title, qty: String(it.quantity), pricePkr: String(it.priceMinor / 100) })),
              }}
            />
          </Card>
          <Card className="mt-4 p-4 sm:p-5">
            <ActionForm action={cancelOrder} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end" confirm="Cancel this order?">
              <input type="hidden" name="id" value={id} />
              <Field label="Cancel this order" htmlFor="reason"><Input id="reason" name="reason" placeholder="Reason (required)" required /></Field>
              <Submit variant="outline">Cancel order</Submit>
            </ActionForm>
          </Card>
        </>
      ) : manual && o.shipmentId ? <Notice>Already booked, so it can no longer be edited. To change it, cancel the shipment and create a new order.</Notice> : null}
    </>
  );
}
