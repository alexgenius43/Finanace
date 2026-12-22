import { getDb, ORG_ID, PERMISSIONS } from "@delta/db";
import { Badge, Card, CardBody, CardHeader, Field, Input, PageHeader, Select, Table, Td, Th } from "@/components/ui";
import { ActionForm, Submit } from "@/components/action-form";
import { DeleteDialog, EditDialog, RowActions } from "@/components/row-actions";
import { requireUser } from "@/lib/session";
import { day } from "@/lib/utils";
import { addUser, deleteUser, saveRoles, updateUser } from "./actions";

export const metadata = { title: "Users & Roles" };

export default async function Users() {
  const me = await requireUser("users:manage");
  const db = await getDb();
  const [users, roles] = await Promise.all([db.collection("users").find({ orgId: ORG_ID }).sort({ role: 1 }).toArray(), db.collection("roles").find({ orgId: ORG_ID }).toArray()]);
  const roleOpts = roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>);
  return (
    <>
      <PageHeader title="Users & Roles" description="Permissions are a configurable matrix, enforced on the server for every page and action. Deny by default." />
      <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
        <Card>
          <CardHeader title="Users" />
          <Table>
            <thead><tr><Th>User</Th><Th>Role</Th><Th>Access until</Th><Th /></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={String(u._id)}>
                  <Td>{u.name}<div className="text-xs text-muted-foreground">{u.email}</div></Td>
                  <Td>{roles.find((r) => r.key === u.role)?.label ?? u.role}{u.status !== "active" ? <Badge tone="negative">{u.status}</Badge> : null}</Td>
                  <Td>{u.accessExpiresAt ? day(u.accessExpiresAt) : "—"}</Td>
                  <Td>
                    <RowActions>
                      <EditDialog title={`Edit ${u.name}`} description={u.email} action={updateUser} id={String(u._id)}>
                        <div className="grid grid-cols-2 gap-3">
                          <Field label="Role" htmlFor={`ur-${u._id}`}><Select id={`ur-${u._id}`} name="role" defaultValue={u.role}>{roleOpts}</Select></Field>
                          <Field label="Status" htmlFor={`us-${u._id}`}><Select id={`us-${u._id}`} name="status" defaultValue={u.status}><option value="active">active</option><option value="archived">archived</option></Select></Field>
                        </div>
                        <Field label="Access until" htmlFor={`ux-${u._id}`} hint="Leave empty for no end date"><Input id={`ux-${u._id}`} name="accessExpiresAt" type="date" defaultValue={u.accessExpiresAt ? new Date(u.accessExpiresAt).toISOString().slice(0, 10) : ""} /></Field>
                        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="pii" defaultChecked={(u.extraPermissions ?? []).includes("pii:full")} className="size-4" /> Can see full phone numbers</label>
                      </EditDialog>
                      {String(u._id) !== me._id && me.role === "owner" ? <DeleteDialog title={`Delete ${u.name}?`} description="Permanent. Their audit history stays. To pause access instead, set status to archived." action={deleteUser} id={String(u._id)} extra={<input type="hidden" name="confirm" value="on" />} /> : null}
                    </RowActions>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
        <Card className="self-start">
          <CardHeader title="Add user" description="Only the owner can delete a user." />
          <CardBody>
            <ActionForm action={addUser} className="grid gap-3" resetOnSuccess>
              <Field label="Name" htmlFor="n"><Input id="n" name="name" required /></Field>
              <Field label="Email" htmlFor="e"><Input id="e" name="email" type="email" required /></Field>
              <Field label="Role" htmlFor="r"><Select id="r" name="role">{roleOpts}</Select></Field>
              <Field label="Temporary password" htmlFor="p" hint="At least 12 characters"><Input id="p" name="password" type="password" minLength={12} required autoComplete="new-password" /></Field>
              <Field label="Access until (accountant)" htmlFor="x"><Input id="x" name="accessExpiresAt" type="date" /></Field>
              <Submit>Add user</Submit>
            </ActionForm>
          </CardBody>
        </Card>
      </div>
      <Card className="mt-4">
        <CardHeader title="Role matrix" description="Owner keeps all permissions. Changes are audited." />
        <ActionForm action={saveRoles}>
          <Table>
            <thead><tr><Th>Permission</Th>{roles.map((r) => <Th key={r.key}>{r.label}</Th>)}</tr></thead>
            <tbody>
              {PERMISSIONS.map((p) => (
                <tr key={p}>
                  <Td mono className="text-xs">{p}</Td>
                  {roles.map((r) => <Td key={r.key}><input type="checkbox" name={`${r.key}|${p}`} defaultChecked={r.permissions.includes(p)} disabled={r.key === "owner"} aria-label={`${r.label}: ${p}`} className="size-4" /></Td>)}
                </tr>
              ))}
            </tbody>
          </Table>
          <div className="p-4 sm:px-5"><Submit size="sm">Save role matrix</Submit></div>
        </ActionForm>
      </Card>
    </>
  );
}
