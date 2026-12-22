import Link from "next/link";
import { acknowledgeAlert, evaluateAlerts, getDb, ORG_ID, updateAlertRule } from "@delta/db";
import { Badge, Card, CardHeader, Empty, Field, Input, PageHeader, Select, Table, Td, Th } from "@/components/ui";
import { ActionForm, Submit } from "@/components/action-form";
import { EditDialog, RowActions } from "@/components/row-actions";
import { has, requireUser } from "@/lib/session";
import { act, str, type ActionState } from "@/lib/action";
import { dt } from "@/lib/utils";

export const metadata = { title: "Alerts" };

async function ack(_: ActionState, fd: FormData) {
  "use server";
  return act("alerts:view", async (ctx) => {
    await acknowledgeAlert(ctx, str(fd, "id"));
    return "Acknowledged";
  }, ["/alerts", "/dashboard"]);
}
async function saveRule(_: ActionState, fd: FormData) {
  "use server";
  const params = Object.fromEntries([...fd.entries()].filter(([k]) => k.startsWith("p:")).map(([k, v]) => [k.slice(2), String(v)]));
  return act("config:approve", async (ctx) => {
    await updateAlertRule(ctx, str(fd, "id"), { enabled: fd.get("enabled") === "on", severity: str(fd, "severity"), params });
    return "Rule saved";
  }, ["/alerts"]);
}
async function evaluate(_: ActionState) {
  "use server";
  return act("alerts:view", async () => `${await evaluateAlerts()} rules fired`, ["/alerts"]);
}

export default async function Alerts({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const u = await requireUser("alerts:view");
  const canEdit = has(u, "config:approve");
  const { all } = await searchParams;
  const db = await getDb();
  const [rows, rules] = await Promise.all([
    db.collection("alerts").find({ orgId: ORG_ID, ...(all ? {} : { acknowledgedAt: null }) }).sort({ createdAt: -1 }).limit(200).toArray(),
    db.collection("alert_rules").find({ orgId: ORG_ID }).toArray(),
  ]);
  return (
    <>
      <PageHeader title="Alerts" description="In-app only. Rules and thresholds are data (alert_rules); the worker evaluates them on a schedule." actions={<><ActionForm action={evaluate}><Submit variant="outline" size="sm">Evaluate now</Submit></ActionForm><Link className="self-center text-sm text-primary hover:underline" href={all ? "/alerts" : "/alerts?all=1"}>{all ? "Open only" : "Include acknowledged"}</Link></>} />
      <Card className="mb-4">
        <Table>
          <thead><tr><Th>Severity</Th><Th>Alert</Th><Th>Raised</Th><Th /></tr></thead>
          <tbody>
            {rows.map((a) => (
              <tr key={String(a._id)}>
                <Td><Badge tone={a.severity === "critical" ? "negative" : a.severity === "warning" ? "warning" : "primary"}>{a.severity}</Badge></Td>
                <Td><Link href={a.href ?? "#"} className="font-medium hover:underline">{a.title}</Link><div className="text-xs text-muted-foreground">{a.detail}</div></Td>
                <Td>{dt(a.createdAt)}</Td>
                <Td>{a.acknowledgedAt ? <span className="text-xs text-muted-foreground">Ack by {a.acknowledgedBy}</span> : <ActionForm action={ack}><input type="hidden" name="id" value={String(a._id)} /><Submit size="xs" variant="outline">Acknowledge</Submit></ActionForm>}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {rows.length === 0 ? <Empty title="No alerts" /> : null}
      </Card>
      <Card>
        <CardHeader title="Rules" description="Turn rules on or off and tune their thresholds. The worker picks up changes on its next run." />
        <Table>
          <thead><tr><Th>Rule</Th><Th>Severity</Th><Th>Thresholds</Th><Th>Enabled</Th>{canEdit ? <Th /> : null}</tr></thead>
          <tbody>
            {rules.map((r) => {
              const id = String(r._id);
              const params = Object.entries((r.params ?? {}) as Record<string, number>);
              return (
                <tr key={id}>
                  <Td>{r.label}</Td><Td>{r.severity}</Td>
                  <Td className="text-[13px]">{params.length ? params.map(([k, v]) => `${k} ${v}`).join(" · ") : "—"}</Td>
                  <Td>{r.enabled ? "Yes" : "No"}</Td>
                  {canEdit ? (
                    <Td>
                      <RowActions>
                        <EditDialog title={r.label} action={saveRule} id={id}>
                          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={r.enabled} className="size-4" /> Enabled</label>
                          <Field label="Severity" htmlFor={`sev-${id}`}><Select id={`sev-${id}`} name="severity" defaultValue={r.severity}>{["info", "warning", "critical"].map((s) => <option key={s} value={s}>{s}</option>)}</Select></Field>
                          {params.map(([k, v]) => <Field key={k} label={k} htmlFor={`${id}-${k}`}><Input id={`${id}-${k}`} name={`p:${k}`} inputMode="decimal" defaultValue={v} required /></Field>)}
                        </EditDialog>
                      </RowActions>
                    </Td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Card>
    </>
  );
}
