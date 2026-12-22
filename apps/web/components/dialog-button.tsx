"use client";

import { useRef } from "react";
import { X } from "lucide-react";
import { Button, type buttonVariants } from "./ui";
import type { VariantProps } from "class-variance-authority";

/** A button that opens a modal dialog (native <dialog>: focus trap, Esc to close). */
export function DialogButton({ label, title, description, variant, size, className, children }: { label: React.ReactNode; title: string; description?: string; className?: string; children: React.ReactNode } & VariantProps<typeof buttonVariants>) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <Button type="button" variant={variant} size={size} className={className} onClick={() => ref.current?.showModal()}>{label}</Button>
      <dialog
        ref={ref}
        onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border bg-card p-0 text-card-foreground shadow-xl backdrop:bg-slate-900/30 backdrop:backdrop-blur-[2px]"
      >
        <div className="flex items-start justify-between gap-3 border-b px-5 py-4">
          <div>
            <h2 className="text-base font-semibold">{title}</h2>
            {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
          </div>
          <button type="button" aria-label="Close" onClick={() => ref.current?.close()} className="grid size-8 shrink-0 place-items-center rounded-md hover:bg-muted"><X className="size-4" /></button>
        </div>
        <div className="p-5">{children}</div>
      </dialog>
    </>
  );
}
