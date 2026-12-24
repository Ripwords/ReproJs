import { DEFAULT_REDACTED_QUERY_PARAMS } from "@reprojs/sdk-utils"

const MASK = "REDACTED"

function decodeName(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, " "))
  } catch {
    return raw
  }
}

/** Mask the value of every `name=value` pair whose name is in `deny`. */
function redactPairs(pairs: string, deny: ReadonlySet<string>): string {
  return pairs
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=")
      if (eq === -1) return pair
      const name = decodeName(pair.slice(0, eq)).toLowerCase()
      return deny.has(name) ? `${pair.slice(0, eq + 1)}${MASK}` : pair
    })
    .join("&")
}

/**
 * Remove secrets from a url before it is stored in a report: the values of
 * sensitive query params (same list as the web SDK), the same params when
 * they ride in the fragment (`#access_token=…`), and `user:pass@` credentials.
 *
 * Works on the string instead of going through `URL` on purpose. The web
 * SDK's `redactUrl` needs `URLSearchParams.set`, which React Native's
 * built-in implementation does not provide (it throws "not implemented"), and
 * `redactUrl` answers a throw by returning the url untouched. On a phone that
 * would be a silent no-op. Everything not redacted is returned byte for byte.
 */
export function redactUrlSecrets(
  url: string,
  redactKeys: readonly string[] = DEFAULT_REDACTED_QUERY_PARAMS,
): string {
  const deny = new Set(redactKeys.map((k) => k.toLowerCase()))

  const hashAt = url.indexOf("#")
  const beforeHash = hashAt === -1 ? url : url.slice(0, hashAt)
  const fragment = hashAt === -1 ? null : url.slice(hashAt + 1)

  const queryAt = beforeHash.indexOf("?")
  const base = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt)
  const query = queryAt === -1 ? null : beforeHash.slice(queryAt + 1)

  // `scheme://user:pass@host` — up to the LAST "@" before the first "/", so
  // a password that itself contains "@" is fully masked and an "@" in the
  // path is left alone.
  let out = base.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, `$1${MASK}@`)
  if (query !== null) out += `?${redactPairs(query, deny)}`
  if (fragment !== null) {
    // A fragment is either params (`#a=1&b=2`) or a client-side route that
    // may carry its own query (`#/reset?token=…`). Both halves are checked: a
    // "?" inside a later param must not shield the params before it.
    const routeQueryAt = fragment.indexOf("?")
    out +=
      routeQueryAt === -1
        ? `#${redactPairs(fragment, deny)}`
        : `#${redactPairs(fragment.slice(0, routeQueryAt), deny)}?${redactPairs(fragment.slice(routeQueryAt + 1), deny)}`
  }
  return out
}
