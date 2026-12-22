"use client";

import { useState } from "react";
import { ActionForm, Submit } from "@/components/action-form";
import { Field, Input, Textarea } from "@/components/ui";
import { saveOrder } from "./actions";

export interface OrderFormInitial {
  id?: string;
  storeName: string;
  name: string;
  phone: string;
  address: string;
  city: string;
  note: string;
  codPkr: string;
  items: { sku: string; title: string; qty: string; pricePkr: string }[];
}

const blank = (): OrderFormInitial["items"][number] => ({ sku: "", title: "", qty: "1", pricePkr: "" });

export function OrderForm({ stores, stock, initial }: { stores: string[]; stock: { sku: string; title: string }[]; initial?: OrderFormInitial }) {
  const [items, setItems] = useState(initial?.items.length ? initial.items : [blank()]);
  const sum = items.reduce((t, it) => t + (Number(it.qty) || 0) * (Number(it.pricePkr.replace(/,/g, "")) || 0), 0);
  const set = (i: number, patch: Partial<OrderFormInitial["items"][number]>) => setItems((rows) => rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const pick = (i: number, sku: string) => {
    const s = stock.find((x) => x.sku.toLowerCase() === sku.trim().toLowerCase());
    set(i, { sku, ...(s && !items[i]!.title ? { title: s.title } : {}) });
  };
  return (
    <ActionForm action={saveOrder} className="grid gap-4">
      {initial?.id ? <input type="hidden" name="id" value={initial.id} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Store / Channel" htmlFor="storeName" hint="Pick a Shopify store or a channel (WhatsApp, Instagram…), or type a new channel name.">
          <Input id="storeName" name="storeName" list="store-names" defaultValue={initial?.storeName} required readOnly={!!initial?.id} />
          <datalist id="store-names">{stores.map((s) => <option key={s} value={s} />)}</datalist>
        </Field>
        <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" name="confirmNewStore" className="size-4" /> Create this channel if it is new</label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Customer name" htmlFor="name"><Input id="name" name="name" defaultValue={initial?.name} required /></Field>
        <Field label="Phone" htmlFor="phone"><Input id="phone" name="phone" inputMode="tel" placeholder="03XX-XXXXXXX" defaultValue={initial?.phone} required /></Field>
        <Field label="Address" htmlFor="address"><Input id="address" name="address" defaultValue={initial?.address} required /></Field>
        <Field label="City" htmlFor="city"><Input id="city" name="city" defaultValue={initial?.city} required /></Field>
      </div>
      <div className="grid gap-2">
        <h3 className="text-sm font-medium">Items</h3>
        <datalist id="skus">{stock.map((s) => <option key={s.sku} value={s.sku}>{s.title}</option>)}</datalist>
        {items.map((it, i) => (
          <div key={i} className="grid grid-cols-[1.2fr_1.6fr_5rem_7rem_auto] items-end gap-2">
            <Field label={i === 0 ? "SKU (from Stock)" : ""} htmlFor={`sku-${i}`}><Input id={`sku-${i}`} name="sku" list="skus" value={it.sku} onChange={(e) => pick(i, e.target.value)} /></Field>
            <Field label={i === 0 ? "Title" : ""} htmlFor={`title-${i}`}><Input id={`title-${i}`} name="title" value={it.title} onChange={(e) => set(i, { title: e.target.value })} /></Field>
            <Field label={i === 0 ? "Qty" : ""} htmlFor={`qty-${i}`}><Input id={`qty-${i}`} name="qty" inputMode="numeric" value={it.qty} onChange={(e) => set(i, { qty: e.target.value })} /></Field>
            <Field label={i === 0 ? "Price (PKR)" : ""} htmlFor={`price-${i}`}><Input id={`price-${i}`} name="price" inputMode="decimal" value={it.pricePkr} onChange={(e) => set(i, { pricePkr: e.target.value })} /></Field>
            <button type="button" className="pb-2 text-sm text-muted-foreground hover:text-foreground" onClick={() => setItems((rows) => (rows.length > 1 ? rows.filter((_, k) => k !== i) : [blank()]))} aria-label="Remove item">✕</button>
          </div>
        ))}
        <button type="button" className="w-fit text-sm text-primary hover:underline" onClick={() => setItems((rows) => [...rows, blank()])}>+ add item</button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="COD (PKR)" htmlFor="cod" hint={`Leave empty to use the items total: Rs ${sum.toLocaleString("en-PK")}`}><Input id="cod" name="cod" inputMode="decimal" defaultValue={initial?.codPkr} /></Field>
        <Field label="Note" htmlFor="note"><Textarea id="note" name="note" rows={2} defaultValue={initial?.note} /></Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Submit name="after" value="save">Save</Submit>
        {initial?.id ? null : <Submit name="after" value="book" variant="outline">Save &amp; book Trax</Submit>}
      </div>
    </ActionForm>
  );
}
