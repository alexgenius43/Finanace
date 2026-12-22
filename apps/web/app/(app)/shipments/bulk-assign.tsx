"use client";

import { useActionState, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button, Select } from "@/components/ui";
import { assignStoreBulk } from "./actions";

const FORM = "bulk-assign";
const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>(`input[name="ids"][form="${FORM}"]`));

/** Header checkbox: ticks or clears every row on the page. */
export function SelectAll() {
  return (
    <input
      type="checkbox"
      aria-label="Select all shipments on this page"
      className="size-4 accent-primary"
      onChange={(e) => {
        boxes().forEach((b) => (b.checked = e.target.checked));
        document.dispatchEvent(new Event("change"));
      }}
    />
  );
}

/** Row checkbox; belongs to the bulk form even though it sits inside the table. */
export function RowBox({ id, cn }: { id: string; cn: string }) {
  return <input type="checkbox" name="ids" value={id} form={FORM} aria-label={`Select ${cn}`} className="size-4 accent-primary" />;
}

/** Appears once something is ticked: pick a store, apply to all ticked shipments. */
export function BulkBar({ stores }: { stores: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState(assignStoreBulk, null);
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
    <form id={FORM} action={action} className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b bg-card px-4 py-2.5 sm:px-5">
      <span className="text-sm font-medium">{count ? `${count} selected` : "Tick shipments to assign a store"}</span>
      <Select name="storeId" required defaultValue="" aria-label="Store" className="h-9 w-48" disabled={!count}>
        <option value="" disabled>Choose store…</option>
        {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </Select>
      <Button type="submit" size="sm" disabled={!count || pending}>{pending ? <Loader2 className="animate-spin" aria-hidden /> : null}Assign store</Button>
      <span aria-live="polite" className={state?.ok ? "text-sm text-positive" : "text-sm text-negative"}>{state ? (state.ok ? state.message : state.error) : ""}</span>
    </form>
  );
}
