"use client";

import { useActionState, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button, Input } from "@/components/ui";
import { deleteSpendBulk } from "./actions";

const FORM = "bulk-delete-spend";
const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>(`input[name="ids"][form="${FORM}"]`));

/** Header checkbox: ticks or clears every row on the page. */
export function SelectAll() {
  return (
    <input
      type="checkbox"
      aria-label="Select all spend rows"
      className="size-4 accent-primary"
      onChange={(e) => {
        boxes().forEach((b) => (b.checked = e.target.checked));
        document.dispatchEvent(new Event("change"));
      }}
    />
  );
}

export function RowBox({ id, label }: { id: string; label: string }) {
  return <input type="checkbox" name="ids" value={id} form={FORM} aria-label={`Select ${label}`} className="size-4 accent-primary" />;
}

/** Delete every ticked row at once. The reason is optional. */
export function BulkBar() {
  const [state, action, pending] = useActionState(deleteSpendBulk, null);
  const [count, setCount] = useState(0);
  useEffect(() => {
    const sync = () => setCount(boxes().filter((b) => b.checked).length);
    document.addEventListener("change", sync);
    return () => document.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    if (state?.ok) {
      boxes().forEach((b) => (b.checked = false));
      document.dispatchEvent(new Event("change"));
    }
  }, [state]);
  return (
    <form
      id={FORM}
      action={action}
      onSubmit={(e) => {
        if (!window.confirm(`Delete ${count} spend row${count === 1 ? "" : "s"}? Their ledger postings will be reversed.`)) e.preventDefault();
      }}
      className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b bg-card px-4 py-2.5 sm:px-5"
    >
      <span className="text-sm font-medium">{count ? `${count} selected` : "Tick rows to delete several at once"}</span>
      <Input name="note" placeholder="Reason (optional)" aria-label="Reason for deleting" className="h-9 w-48" disabled={!count} />
      <Button type="submit" variant="outline" size="sm" disabled={!count || pending} className="text-negative">
        {pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
        Delete selected
      </Button>
      <p aria-live="polite" className={`whitespace-pre-line text-sm empty:hidden ${state?.ok ? "text-positive" : "text-negative"}`}>{state ? (state.ok ? state.message : state.error) : ""}</p>
    </form>
  );
}
