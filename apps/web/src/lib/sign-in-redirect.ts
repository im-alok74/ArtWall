const STUDIO_PATH = /^\/studio(\/|$)/;

export const isStudioPath = (pathname: string) => STUDIO_PATH.test(pathname);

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
