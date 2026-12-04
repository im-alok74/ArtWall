import type { Metadata } from "next";

import { AuthPage } from "@/components/auth/auth-page";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage(props: PageProps<"/sign-in">) {
  // `next` is an alias for `callbackUrl`: the marketplace's auth gates link
  // to /sign-in?next=<path> (docs/archive/plans/CHANGES-PLAN.md §1). Both go through
  // AuthPage's safeLocalPath, which rejects anything that is not a local path.
  const { callbackUrl, next, error } = await props.searchParams;
  const returnTo = [callbackUrl, next].find((v) => typeof v === "string");

  return (
    <AuthPage
      mode="sign-in"
      callbackUrl={returnTo}
      errorCode={typeof error === "string" ? error : undefined}
      googleEnabled={Boolean(
        process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      )}
    />
  );
}
