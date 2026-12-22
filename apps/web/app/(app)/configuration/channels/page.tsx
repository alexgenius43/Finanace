import { getDb, ORG_ID } from "@delta/db";
import { Badge, Card, CardHeader, Empty, Field, Input, Notice, PageHeader, Table, Td, Th } from "@/components/ui";
import { ActionForm, Submit } from "@/components/action-form";
import { has, requireUser } from "@/lib/session";
import { addChannel, renameChannelAction } from "./actions";

export const metadata = { title: "Channels" };

export default async function Channels() {
  const u = await requireUser("profit:view");
  const manage = has(u, "shipments:manage");
  const db = await getDb();
  const [stores, counts] = await Promise.all([
    db.collection("stores").find({ orgId: ORG_ID }).sort({ name: 1 }).toArray(),
    db.collection("orders").aggregate<{ _id: string; n: number }>([{ $match: { orgId: ORG_ID } }, { $group: { _id: "$storeId", n: { $sum: 1 } } }]).toArray(),
  ]);
  const n = new Map(counts.map((c) => [c._id, c.n]));
  return (
    <>
      <PageHeader title="Stores & channels" description="Shopify orders come from stores. Orders from WhatsApp and other social media come from channels. Both work the same in orders, expenses, ads and filters." />
      {manage ? (
        <Card className="mb-4 p-4 sm:p-5">
          <ActionForm action={addChannel} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end" resetOnSuccess>
            <Field label="New channel" htmlFor="ch-name" hint="e.g. WhatsApp, Instagram, Facebook"><Input id="ch-name" name="name" required maxLength={60} /></Field>
            <Submit>Add channel</Submit>
          </ActionForm>
        </Card>
      ) : null}
      <Card>
        <CardHeader title={`${stores.length} stores & channels`} />
        <Table>
          <thead><tr><Th>Name</Th><Th>Type</Th><Th align="right">Orders</Th>{manage ? <Th>Rename</Th> : null}</tr></thead>
          <tbody>
            {stores.map((s) => {
              const channel = s.platform === "manual";
              return (
                <tr key={String(s._id)}>
                  <Td>{s.name}</Td>
                  <Td><Badge tone="neutral">{channel ? "Channel" : "Store"}</Badge></Td>
                  <Td align="right">{n.get(String(s._id)) ?? 0}</Td>
                  {manage ? (
                    <Td>
                      {channel ? (
                        <ActionForm action={renameChannelAction} className="flex items-center gap-2">
                          <input type="hidden" name="id" value={String(s._id)} />
                          <Input name="name" defaultValue={s.name} aria-label="Channel name" className="h-8 w-48" required maxLength={60} />
                          <Submit size="xs" variant="outline">Save</Submit>
                        </ActionForm>
                      ) : <span className="text-xs text-muted-foreground">Named by Shopify</span>}
                    </Td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </Table>
        {stores.length === 0 ? <Empty title="Nothing yet">Add a channel above, or connect Shopify.</Empty> : null}
      </Card>
      <div className="mt-3"><Notice>Order numbers keep their original prefix when a channel is renamed.</Notice></div>
    </>
  );
}
