import { getDb, ORG_ID, balances, crBal } from "@delta/db";
import { karachiDate } from "@delta/core";
import { Card, CardBody, CardHeader, Empty, Field, Input, Line, Notice, PageHeader, Select, StatusBadge, Table, Td, Th } from "@/components/ui";
import { ActionForm, Submit } from "@/components/action-form";
import { FilterBar, FInput, FSelect } from "@/components/filters";
import { has, requireUser } from "@/lib/session";
import { pkr } from "@/lib/utils";
import { BulkBar, RowBox, SelectAll } from "./bulk-delete";
import { addAccount, addSpend, assign, deleteSpend, editSpend, moveSpend, payCard } from "./actions";

export const metadata = { title: "Ads" };

export default async function Ads({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser("profit:view");
  const sp = await searchParams;
  const today = karachiDate();
  const from = sp.from ?? `${today.slice(0, 7)}-01`;
  const to = sp.to ?? today;
  const db = await getDb();
  const [accounts, stores] = await Promise.all([db.collection("ad_accounts").find({ orgId: ORG_ID }).toArray(), db.collection("stores").find({ orgId: ORG_ID }).toArray()]);
  const match: Record<string, unknown> = { orgId: ORG_ID, date: { $gte: from, $lte: to }, deletedAt: { $exists: false } };
  if (sp.account) match.adAccountId = sp.account;
  const byCampaign = await db.collection("ad_spend_daily").aggregate<{ _id: { a: string; c: string }; name: string; spend: number; rev: number; purchases: number; allocation: string; storeId: string | null }>([
    { $match: match },
    { $group: { _id: { a: "$adAccountId", c: "$campaignId" }, name: { $last: "$campaignName" }, spend: { $sum: "$spendMinor" }, rev: { $sum: "$revenueMinor" }, purchases: { $sum: "$purchases" }, allocation: { $last: "$allocation" }, storeId: { $last: "$storeId" } } },
    { $sort: { spend: -1 } },
  ]).toArray();
  const unallocated = byCampaign.filter((c) => c.allocation === "unallocated");
  const canEdit = has(u, "journal:adjust");
  const [b, dailyRows] = await Promise.all([
    balances(ORG_ID, {}),
    canEdit ? db.collection("ad_spend_daily").find(match).sort({ date: -1, spendMinor: -1 }).limit(300).toArray() : Promise.resolve([]),
  ]);
  const cardPayable = crBal(b, "card_payable");
  const storeName = new Map(stores.map((s) => [String(s._id), s.name]));
  const canManage = has(u, "integrations:manage");
  const accountName = new Map(accounts.map((a) => [String(a._id), a.label as string]));
  accountName.set("manual", "Manual (no account)");

  return (
    <>
      <PageHeader title="Ads" description="Meta spend by campaign, recorded against the store or channel that incurred it. PKR, paid by card: daily spend credits card payable; card bills debit it." />
      <FilterBar>
        <FInput name="from" label="From" type="date" value={from} />
        <FInput name="to" label="To" type="date" value={to} />
        <FSelect name="account" label="Ad account" value={sp.account} options={accounts.map((a) => ({ value: String(a._id), label: a.label }))} />
      </FilterBar>

      {unallocated.length ? (
        <Card className="mb-4">
          <CardHeader title={`Unallocated campaigns (${unallocated.length})`} description="Excluded from the division until assigned. Shared ad account: split by actual spend per campaign (agreement 5.4)." />
          <Table>
            <thead><tr><Th>Campaign</Th><Th align="right">Spend in range</Th><Th>Assign</Th></tr></thead>
            <tbody>
              {unallocated.map((c) => (
                <tr key={c._id.c}>
                  <Td>{c.name}<div className="font-mono text-xs text-muted-foreground">{c._id.c}</div></Td>
                  <Td align="right">{pkr(c.spend)}</Td>
                  <Td>
                    {canManage ? (
                      <ActionForm action={assign} className="flex flex-wrap gap-2">
                        <input type="hidden" name="adAccountId" value={c._id.a} />
                        <input type="hidden" name="campaignId" value={c._id.c} />
                        <Select name="target" className="h-8 w-56 text-[13px]" aria-label="Assign to">
                          {stores.map((s) => <option key={String(s._id)} value={`local-ecom:${s._id}`}>This division — {s.name}</option>)}
                          <option value="other:">Another Delta Labs division (exclude)</option>
                        </Select>
                        <Submit size="xs" variant="outline">Assign</Submit>
                      </ActionForm>
                    ) : <StatusBadge status="unallocated" />}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Spend by campaign" description="ROAS is Meta-attributed and informational only; profit uses delivered and settled revenue." />
          <Table>
            <thead><tr><Th>Campaign</Th><Th>Store / Channel</Th><Th>Allocation</Th><Th align="right">Spend</Th><Th align="right">Purchases (Meta)</Th><Th align="right">ROAS (Meta)</Th></tr></thead>
            <tbody>
              {byCampaign.map((c) => (
                <tr key={c._id.a + c._id.c}>
                  <Td>{c.name}</Td><Td>{c.storeId ? storeName.get(c.storeId) : "—"}</Td><Td><StatusBadge status={c.allocation === "division" ? "active" : c.allocation} /></Td>
                  <Td align="right">{pkr(c.spend)}</Td><Td align="right">{c.purchases}</Td><Td align="right">{c.spend ? (c.rev / c.spend).toFixed(2) + "×" : "—"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {byCampaign.length === 0 ? <Empty title="No ad spend in this range" /> : null}
        </Card>
        <Card>
          <CardHeader title="Card payable" description="Ad spend and card payments reconcile separately." />
          <CardBody>
            <Line label="Outstanding on card" value={pkr(cardPayable)} strong />
            {has(u, "withdrawal:pay") ? (
              <ActionForm action={payCard} className="mt-4 grid gap-3" resetOnSuccess>
                <Field label="Card bill paid (PKR)" htmlFor="amt"><Input id="amt" name="amount" inputMode="decimal" required /></Field>
                <Field label="Date" htmlFor="d"><Input id="d" name="date" type="date" defaultValue={today} required /></Field>
                <Field label="Bank reference" htmlFor="ref"><Input id="ref" name="ref" required /></Field>
                <Submit variant="outline">Record payment</Submit>
              </ActionForm>
            ) : <div className="mt-3"><Notice>Only the finance reviewer or owner records card payments.</Notice></div>}
          </CardBody>
        </Card>
      </div>

      {canManage ? (
        <Card className="mt-4">
          <CardHeader title="Ad accounts" description="Add as many ad accounts as you run. Spend rows are filed under an account and a store. For Meta sync, tick the box, then enter the access token on the Integrations page and enable it." />
          <Table>
            <thead><tr><Th>Name</Th><Th>Account id</Th><Th>Status</Th></tr></thead>
            <tbody>{accounts.map((a) => <tr key={String(a._id)}><Td>{a.label}</Td><Td className="font-mono text-xs">{String(a.externalId).startsWith("manual-") ? "—" : a.externalId}</Td><Td><StatusBadge status={a.status === "active" ? "active" : a.status} /></Td></tr>)}</tbody>
          </Table>
          <CardBody>
            <ActionForm action={addAccount} className="grid gap-3 sm:grid-cols-3" resetOnSuccess>
              <Field label="Name" htmlFor="aa-label"><Input id="aa-label" name="label" placeholder="Delta Home ads" required /></Field>
              <Field label="Meta ad account id (optional)" htmlFor="aa-ext"><Input id="aa-ext" name="externalId" inputMode="numeric" placeholder="1234567890" /></Field>
              <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" name="syncFromMeta" className="size-4" /> Sync spend from Meta</label>
              <div className="sm:col-span-3"><Submit variant="outline">Add ad account</Submit></div>
            </ActionForm>
          </CardBody>
        </Card>
      ) : null}

      {canEdit ? (
        <Card className="mt-4">
          <CardHeader title="Add ad spend by hand" description="For spend that is not synced from Meta (WhatsApp / social campaigns, boosts, agencies). A store or channel is required." />
          <CardBody>
            <ActionForm action={addSpend} className="grid gap-3 sm:grid-cols-3" resetOnSuccess>
              <Field label="Date" htmlFor="as-date"><Input id="as-date" name="date" type="date" defaultValue={today} required /></Field>
              <Field label="Amount (PKR)" htmlFor="as-amount"><Input id="as-amount" name="amount" inputMode="decimal" required /></Field>
              <Field label="Ad account" htmlFor="as-acct"><Select id="as-acct" name="adAccountId" required>{accounts.map((a) => <option key={String(a._id)} value={String(a._id)}>{a.label}</option>)}<option value="manual">Manual (no account)</option></Select></Field>
              <Field label="Store / Channel" htmlFor="as-store"><Input id="as-store" name="storeName" list="as-stores" required /><datalist id="as-stores">{stores.map((s) => <option key={String(s._id)} value={s.name} />)}</datalist></Field>
              <Field label="Label (optional)" htmlFor="as-label"><Input id="as-label" name="label" placeholder="Reel boost" /></Field>
              <Field label="Note" htmlFor="as-note"><Input id="as-note" name="note" required /></Field>
              <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" name="confirmNewStore" className="size-4" /> Create this channel if it is new</label>
              <div className="sm:col-span-3"><Submit>Add spend</Submit></div>
            </ActionForm>
          </CardBody>
        </Card>
      ) : null}

      {canEdit ? (
        <Card className="mt-4">
          <CardHeader title="Daily spend rows" description="Edit or delete a day's spend. The ledger is never edited in place: the old posting is reversed and the new amount posted (not possible once that month is closed). Edited rows are kept as you set them; Meta sync won't overwrite them. Every change is in the audit log." />
          <BulkBar />
          <Table>
            <thead><tr><Th><SelectAll /></Th><Th>Date</Th><Th>Campaign</Th><Th>Ad account</Th><Th>Store / Channel</Th><Th align="right">Spend</Th><Th>Move</Th><Th>Edit</Th><Th>Delete</Th></tr></thead>
            <tbody>
              {dailyRows.map((r) => {
                const id = String(r._id);
                const meta = r.manualOverride?.meta?.spendMinor;
                return (
                  <tr key={id}>
                    <Td><RowBox id={id} label={`${r.campaignName} on ${r.date}`} /></Td>
                    <Td className="whitespace-nowrap">{r.date}</Td>
                    <Td>{r.campaignName}{r.source === "manual" ? <div className="text-xs text-muted-foreground">Added by hand{r.note ? ` · ${r.note}` : ""}</div> : null}{r.manualOverride ? <div className="text-xs text-muted-foreground">Edited by {r.manualOverride.byName}{meta != null ? ` · Meta: ${pkr(meta)}` : ""}</div> : null}</Td>
                    <Td>{accountName.get(r.adAccountId) ?? r.adAccountId}</Td>
                    <Td>{r.storeId ? storeName.get(r.storeId) : "—"}</Td>
                    <Td align="right">{pkr(r.spendMinor)}</Td>
                    <Td>
                      <ActionForm action={moveSpend} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="id" value={id} />
                        {r.source === "manual" ? <Select name="adAccountId" defaultValue={r.adAccountId} className="h-8 w-36 text-[13px]" aria-label="Ad account">{accounts.map((a) => <option key={String(a._id)} value={String(a._id)}>{a.label}</option>)}<option value="manual">Manual (no account)</option></Select> : null}
                        <Input name="storeName" list="as-stores" defaultValue={r.storeId ? storeName.get(r.storeId) : ""} aria-label="Store" className="h-8 w-32 text-[13px]" />
                        <label className="flex items-center gap-1 text-xs"><input type="checkbox" name="confirmNewStore" className="size-3.5" /> New</label>
                        <Input name="note" placeholder="Reason" aria-label="Reason for moving" className="h-8 w-28 text-[13px]" required />
                        <Submit size="xs" variant="outline">Move</Submit>
                      </ActionForm>
                    </Td>
                    <Td>
                      <ActionForm action={editSpend} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="id" value={id} />
                        <Input name="amount" inputMode="decimal" defaultValue={(r.spendMinor / 100).toFixed(2)} aria-label={`New spend for ${r.campaignName} on ${r.date}`} className="h-8 w-28 text-[13px]" required />
                        <Input name="note" placeholder="Reason" aria-label="Reason for the change" className="h-8 w-36 text-[13px]" required />
                        <Submit size="xs" variant="outline">Save</Submit>
                      </ActionForm>
                    </Td>
                    <Td>
                      <ActionForm action={deleteSpend} confirm={`Delete ${r.campaignName} spend on ${r.date}? The ledger posting will be reversed.`} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="id" value={id} />
                        <Input name="note" placeholder="Reason (optional)" aria-label="Reason for deleting" className="h-8 w-32 text-[13px]" />
                        <Submit size="xs" variant="ghost" className="text-negative">Delete</Submit>
                      </ActionForm>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          {dailyRows.length === 0 ? <Empty title="No ad spend rows in this range" /> : null}
          {dailyRows.length === 300 ? <CardBody><Notice>Showing the latest 300 rows. Narrow the date range or pick an ad account to see the rest.</Notice></CardBody> : null}
        </Card>
      ) : null}
    </>
  );
}
