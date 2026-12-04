import type { Metadata } from "next";
import Link from "next/link";

import { ResetPasswordForm } from "@/components/auth/password-forms";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Choose a new password",
  robots: { index: false, follow: false },
};

export default async function ResetPasswordPage() {
  // The emailed link signs you in (via /api/auth/callback) before landing here.
  const user = await getSessionUser();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-5 px-5 pt-14 pb-16 sm:pt-22">
      <h1 className="font-heading text-section">Choose a new password</h1>
      {user ? (
        <ResetPasswordForm />
      ) : (
        <p className="text-sm leading-6">
          This page needs a reset link that is still valid.{" "}
          <Link href="/forgot-password" className="underline underline-offset-4">
            Ask for a new one
          </Link>
          .
        </p>
      )}
    </main>
  );
}
