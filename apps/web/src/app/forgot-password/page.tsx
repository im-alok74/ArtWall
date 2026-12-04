import type { Metadata } from "next";
import Link from "next/link";

import { ForgotPasswordForm } from "@/components/auth/password-forms";

export const metadata: Metadata = {
  title: "Forgot password",
  robots: { index: false, follow: false },
};

export default function ForgotPasswordPage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-5 px-5 pt-14 pb-16 sm:pt-22">
      <h1 className="font-heading text-section">Reset your password</h1>
      <p className="text-muted-foreground text-sm leading-6">
        Enter your email and we&rsquo;ll send you a link to choose a new password.
      </p>
      <ForgotPasswordForm />
      <Link href="/sign-in" className="text-center text-sm underline underline-offset-4">
        Back to sign in
      </Link>
    </main>
  );
}
