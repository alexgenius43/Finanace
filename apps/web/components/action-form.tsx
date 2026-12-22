"use client";

import { useActionState, useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import { Loader2 } from "lucide-react";
import { Button, buttonVariants } from "./ui";
import { cn } from "@/lib/utils";
import type { VariantProps } from "class-variance-authority";

type State = { ok: boolean; message?: string; error?: string; at?: number } | null;

/** Form bound to a server action; shows inline success/error near the submit button (aria-live). */
export function ActionForm({
  action,
  children,
  className,
  resetOnSuccess = false,
  confirm,
  printOnSuccess = false,
}: {
  action: (prev: State, fd: FormData) => Promise<State>;
  children: React.ReactNode;
  className?: string;
  resetOnSuccess?: boolean;
  confirm?: string;
  printOnSuccess?: boolean;
}) {
  const [state, formAction] = useActionState(action, null);
  const ref = useRef<HTMLFormElement>(null);
  const printRequested = useRef(false);
  useEffect(() => {
    if (state?.ok && resetOnSuccess) ref.current?.reset();
    // Forms inside a dialog close it once saved; the refreshed row is the feedback.
    if (state?.ok) ref.current?.closest("dialog")?.close();
    if (state?.ok && printRequested.current) {
      printRequested.current = false;
      window.setTimeout(() => window.print(), 0);
    }
  }, [state, resetOnSuccess]);
  return (
    <form
      ref={ref}
      action={formAction}
      className={className}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
        else {
          const submitter = e.nativeEvent.submitter as HTMLButtonElement | null;
          printRequested.current = printOnSuccess && submitter?.value === "save-and-print";
        }
      }}
    >
      {children}
      <p aria-live="polite" className={cn("whitespace-pre-line text-sm empty:hidden", state?.ok ? "text-positive" : "text-negative")}>
        {state ? (state.ok ? state.message : state.error) : ""}
      </p>
    </form>
  );
}

export function Submit({ children, variant, size, className, name, value }: { children: React.ReactNode; className?: string; name?: string; value?: string } & VariantProps<typeof buttonVariants>) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} size={size} name={name} value={value} disabled={pending} className={className} aria-busy={pending}>
      {pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
      {children}
    </Button>
  );
}
