"use client";

import { useActionState, useState } from "react";
import { Field, Input } from "@/components/ui";
import { Submit } from "@/components/action-form";
import { login } from "./actions";

/** One form: email and password. Values are controlled so a
 *  failed attempt never wipes what the person typed (React resets uncontrolled forms after every action). */
export function LoginForm() {
  const [state, action] = useActionState(login, null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  return (
    <form action={action} className="mt-6 grid gap-4">
      <Field label="Email" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <p aria-live="polite" className="text-sm text-negative empty:hidden">{state?.error ?? ""}</p>
      <Submit className="w-full">Sign in</Submit>
    </form>
  );
}
