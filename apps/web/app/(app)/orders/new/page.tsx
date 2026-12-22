import { getDb, listStoreNames, ORG_ID } from "@delta/db";
import { Card, PageHeader } from "@/components/ui";
import { getCtx } from "@/lib/session";
import { OrderForm } from "../order-form";

export const metadata = { title: "New order" };

export default async function NewOrder() {
  const ctx = await getCtx("shipments:manage");
  const [stores, stock] = await Promise.all([listStoreNames(ctx), getDb().then((db) => db.collection("stock_items").find({ orgId: ORG_ID }).sort({ sku: 1 }).toArray())]);
  return (
    <>
      <PageHeader title="New order" description="Log an order closed on WhatsApp or social media. Items tied to Stock give exact cost and profit." />
      <Card className="p-4 sm:p-5">
        <OrderForm stores={stores.map((s) => s.name)} stock={stock.map((s) => ({ sku: String(s.sku), title: String(s.title ?? s.sku) }))} />
      </Card>
    </>
  );
}
