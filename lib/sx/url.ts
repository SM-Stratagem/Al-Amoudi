/** Where to go after signing in.
 *
 *  Only a path on this site is allowed. An absolute URL, a protocol-relative
 *  "//evil.example", or a backslash form that some browsers normalise to one,
 *  would turn the sign-in page into an open redirect: a link that looks like
 *  ours, takes a real password, and lands somewhere else. */
export function safeNext(raw: string | null | undefined, fallback = "/dashboard"): string {
  if (!raw) return fallback;
  if (!raw.startsWith("/")) return fallback;            // absolute, or a bare word
  if (raw.startsWith("//") || raw.startsWith("/\\")) return fallback;  // protocol-relative
  if (/[\u0000-\u001F\u007F]/.test(raw)) return fallback;             // control characters
  return raw;
}
