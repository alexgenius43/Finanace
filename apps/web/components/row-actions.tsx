import { Pencil, Trash2 } from "lucide-react";
import { ActionForm, Submit } from "./action-form";
import { DialogButton } from "./dialog-button";
import { Input } from "./ui";

type Action = Parameters<typeof ActionForm>[0]["action"];

/** Right-aligned cell content for a row's buttons. */
export function RowActions({ children }: { children: React.ReactNode }) {
  return <div className="flex items-center justify-end gap-0.5">{children}</div>;
}

/** "Edit" opens a dialog holding the row's form. */
export function EditDialog({ title, description, action, id, label = "Edit", children }: { title: string; description?: string; action: Action; id: string; label?: string; children: React.ReactNode }) {
  return (
    <DialogButton label={<><Pencil aria-hidden />{label}</>} title={title} description={description} variant="ghost" size="xs">
      <ActionForm action={action} className="grid gap-3">
        <input type="hidden" name="id" value={id} />
        {children}
        <Submit className="justify-self-end">Save</Submit>
      </ActionForm>
    </DialogButton>
  );
}

/** "Delete" (or Cancel / Void) asks for confirmation in a dialog, optionally with a reason. */
export function DeleteDialog({ title, description, action, id, label = "Delete", reason, extra }: { title: string; description?: string; action: Action; id: string; label?: string; reason?: { name?: string; required?: boolean }; extra?: React.ReactNode }) {
  return (
    <DialogButton label={<><Trash2 aria-hidden />{label}</>} title={title} description={description} variant="ghost" size="xs" className="text-negative hover:bg-negative-soft">
      <ActionForm action={action} className="grid gap-3">
        <input type="hidden" name="id" value={id} />
        {extra}
        {reason ? <Input name={reason.name ?? "reason"} placeholder={reason.required ? "Reason (required)" : "Reason (optional)"} aria-label="Reason" required={reason.required} /> : null}
        <Submit variant="destructive" className="justify-self-end">{label}</Submit>
      </ActionForm>
    </DialogButton>
  );
}
