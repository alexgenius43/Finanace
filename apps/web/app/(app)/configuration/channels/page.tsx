import { getDb, ORG_ID } from "@delta/db";
import { Badge, Card, CardHeader, Empty, Field, Input, Notice, PageHeader, Table, Td, Th } from "@/components/ui";
import { ActionForm, Submit } from "@/components/action-form";
import { DeleteDialog, EditDialog, RowActions } from "@/components/row-actions";
import { has, requireUser } from "@/lib/session";
import { addChannel, removeChannel, renameChannelAction } from "./actions";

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
          <thead><tr><Th>Name</Th><Th>Type</Th><Th align="right">Orders</Th>{manage ? <Th /> : null}</tr></thead>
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
                        <RowActions>
                          <EditDialog title="Rename channel" action={renameChannelAction} id={String(s._id)} label="Rename">
                            <Field label="Name" htmlFor={`ch-${s._id}`}><Input id={`ch-${s._id}`} name="name" defaultValue={s.name} required maxLength={60} /></Field>
                          </EditDialog>
                          {!n.get(String(s._id)) ? <DeleteDialog title={`Delete ${s.name}?`} description="Only channels that were never used can be deleted." action={removeChannel} id={String(s._id)} /> : null}
                        </RowActions>
                      ) : <div className="text-right text-xs text-muted-foreground">Named by Shopify</div>}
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
