"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { requestPasswordReset, updatePassword } from "@/features/onboarding/auth-actions";

const input =
  "border-input focus:border-foreground h-11 border bg-white px-3 text-base transition-colors outline-none";
const button =
  "bg-foreground inline-flex h-12 items-center justify-center px-5 text-sm font-medium text-white disabled:opacity-60";
const panel = "border-border flex w-full flex-col gap-4 border bg-white p-5 sm:p-6";
const FAILED = "Something went wrong on our side. Try again in a moment.";

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, start] = useTransition();

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    start(async () => {
      try {
        const result = await requestPasswordReset(email);
        if (result.error) setError(result.error.message);
        else setSent(true);
      } catch {
        setError(FAILED);
      }
    });
  }

  if (sent) {
    // Same message whether or not the address has an account (SEC-2.12).
    return (
      <p role="status" className={`${panel} text-sm leading-6`}>
        If there is an account for {email}, a reset link is on its way. Open it in this
        browser.
      </p>
    );
  }

  return (
    <form onSubmit={submit} className={panel}>
      <label className="flex flex-col gap-2 text-sm">
        Email address
        <input
          className={input}
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          disabled={pending}
          required
        />
      </label>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <button className={button} disabled={pending}>
        {pending ? "One moment…" : "Send reset link"}
      </button>
    </form>
  );
}

export function ResetPasswordForm() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    start(async () => {
      try {
        const result = await updatePassword(password);
        if (result.error) setError(result.error.message);
        else setSaved(true);
      } catch {
        setError(FAILED);
      }
    });
  }

  if (saved) {
    return (
      <p role="status" className={`${panel} text-sm leading-6`}>
        Your password has been changed.{" "}
        <Link href="/studio" className="underline underline-offset-4">
          Go to your studio
        </Link>
      </p>
    );
  }

  return (
    <form onSubmit={submit} className={panel}>
      <label className="flex flex-col gap-2 text-sm">
        New password
        <input
          className={input}
          type="password"
          autoComplete="new-password"
          minLength={8}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="At least 8 characters"
          disabled={pending}
          required
        />
      </label>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <button className={button} disabled={pending}>
        {pending ? "Saving…" : "Set new password"}
      </button>
    </form>
  );
}
