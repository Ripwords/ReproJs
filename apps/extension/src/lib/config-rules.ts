import type { Config, ConfigInput } from "../types"
import { toOrigin } from "./origin"

const KEY_RE = /^rp_pk_[A-Za-z0-9]{24}$/

/**
 * Origin of an intake endpoint, or null when it is not an http(s) URL.
 *
 * `new URL("localhost:3003")` does not throw: it parses as scheme
 * "localhost:" and its `.origin` is the string "null". Never hand that to
 * chrome.permissions — the match pattern "null/*" makes every call reject.
 */
export function intakeOriginOf(endpoint: string): string | null {
  return toOrigin(endpoint)
}

/** First problem with a config the user typed, or null when it can be saved. */
export function validateConfigInput(input: ConfigInput): string | null {
  if (input.label.trim().length === 0) return "Label is required."
  if (!KEY_RE.test(input.projectKey)) {
    return "Project key must match rp_pk_ followed by 24 letters or digits."
  }
  let originUrl: URL
  try {
    originUrl = new URL(input.origin)
  } catch {
    return "Origin must be a valid URL (e.g. https://staging.acme.com)."
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
    return "Origin must use http or https."
  }
  if (`${originUrl.origin}` !== input.origin) {
    return "Origin must be scheme + host (+ port) only, with no path."
  }
  if (intakeOriginOf(input.intakeEndpoint) === null) {
    return "Intake endpoint must start with http:// or https:// (e.g. https://feedback.example.com) — add http:// or https:// in front."
  }
  return null
}

/**
 * - granted: both host permissions are held; the widget loads.
 * - pending: a permission is missing (or could not be checked); Grant fixes it.
 * - invalid: the saved intake endpoint is unusable; only Remove makes sense.
 */
export type PermissionStatus = "granted" | "pending" | "invalid"

/**
 * Attach a permission status to every config. One config failing must never
 * hide the others: a rejected check here used to reject the whole list, so
 * the popup rendered empty and the bad config could not even be removed.
 */
export async function withPermissionStatus<C extends Config>(
  configs: readonly C[],
  hasPermission: (origin: string) => Promise<boolean>,
): Promise<Array<C & { permission: PermissionStatus }>> {
  return Promise.all(
    configs.map(async (c) => {
      const intake = intakeOriginOf(c.intakeEndpoint)
      if (intake === null) return { ...c, permission: "invalid" as const }
      try {
        const [pageOk, intakeOk] = await Promise.all([
          hasPermission(c.origin),
          hasPermission(intake),
        ])
        return {
          ...c,
          permission: pageOk && intakeOk ? ("granted" as const) : ("pending" as const),
        }
      } catch {
        return { ...c, permission: "pending" as const }
      }
    }),
  )
}

/**
 * Host permissions that become unused once `removed` is gone. Only the page
 * origin is ever a candidate: the intake origin is shared by design (most
 * testers point every config at one dashboard) and is never revoked here.
 * The page origin is kept when any remaining config uses it either as its
 * own page origin or as its intake host — revoking it would silently break
 * that other config's injection or proxy fetch.
 */
export function permissionsToRevoke(removed: Config, remaining: readonly Config[]): string[] {
  const stillUsed = remaining.some(
    (c) => c.origin === removed.origin || intakeOriginOf(c.intakeEndpoint) === removed.origin,
  )
  return stillUsed ? [] : [removed.origin]
}

/**
 * Injection and the proxy both resolve a tab by exact origin and take the
 * first match, so a second config for the same origin can never be
 * selected — it would just confuse the tester about which project key is in
 * use. Refuse it up front.
 */
export function canAddConfig(
  origin: string,
  existing: readonly Config[],
): { ok: true } | { ok: false; message: string } {
  const dup = existing.find((c) => c.origin === origin)
  if (dup) {
    return {
      ok: false,
      message: `${origin} already has a config ("${dup.label}"). Remove it first to use a different project key.`,
    }
  }
  return { ok: true }
}
