// Header ALLOWLIST for requests the service worker makes on a page's behalf.
//
// A MAIN-world attacker on an allowlisted tab can put anything in the
// message's headers, and the X-Repro-Origin the worker attaches makes the
// intake treat the whole request as trusted. A blocklist would make every
// auth-sensitive or trust-bearing header nobody thought of an attack, so
// only headers named here are forwarded. Add one intentionally or not at all.
//
//   content-type     — except for FormData, where fetch must write the
//                      multipart boundary itself.
//   idempotency-key  — the SDK sends one per report and reuses it on retry;
//                      without it a retry through the extension files a
//                      duplicate report. It carries no trust: it only lets
//                      the intake recognise a repeat from the same project.
//   x-repro-origin   — always the worker-derived tab origin, never a value
//                      from the page.

// Visible ASCII, bounded. Anything else (control characters, non-Latin-1)
// makes fetch() throw on the header and would lose the report over a key.
const IDEMPOTENCY_KEY_RE = /^[\x21-\x7e]{1,255}$/

function lookup(supplied: unknown, name: string): string | undefined {
  if (typeof supplied !== "object" || supplied === null) return undefined
  for (const [key, value] of Object.entries(supplied)) {
    if (key.toLowerCase() === name && typeof value === "string") return value
  }
  return undefined
}

export function forwardedHeaders(
  supplied: Record<string, string> | undefined,
  opts: { tabOrigin: string; isFormData: boolean },
): Record<string, string> {
  const headers: Record<string, string> = {}
  const contentType = lookup(supplied, "content-type")
  if (contentType && !opts.isFormData) headers["content-type"] = contentType
  const idempotencyKey = lookup(supplied, "idempotency-key")
  if (idempotencyKey !== undefined && IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    headers["idempotency-key"] = idempotencyKey
  }
  headers["x-repro-origin"] = opts.tabOrigin
  return headers
}
