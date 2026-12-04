const STUDIO_PATH = /^\/studio(\/|$)/;

export const isStudioPath = (pathname: string) => STUDIO_PATH.test(pathname);

/**
 * `value` if it is a path on this site, else undefined. Resolved with the same
 * URL parser a browser uses, because prefix checks miss `/\evil.com` and
 * "/<tab>/evil.com", which both resolve to another host.
 */
export function safeLocalPath(value: string | null | undefined): string | undefined {
  if (!value?.startsWith("/")) return undefined;
  const base = "http://local.invalid";
  return new URL(value, base).origin === base ? value : undefined;
}

/** Sign-in URL that returns the visitor to where they were headed. */
export function signInRedirectPath(pathname: string, search = ""): string {
  return `/sign-in?callbackUrl=${encodeURIComponent(pathname + search)}`;
}

/**
 * The studio path to resume at after sign-in, from the `x-pathname` header the
 * proxy stamps on the request. The header is absent on prefetches (the proxy
 * skips them) and a client can send its own there, so anything that is not a
 * studio path falls back to the studio home rather than being trusted.
 */
export function studioReturnPath(header: string | null): string {
  return header && isStudioPath(header) ? header : "/studio";
}
