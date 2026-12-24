import { RingBuffer, redactHeaders } from "@reprojs/sdk-utils"
import { redactUrlSecrets } from "./redact-url"

export interface NetworkEntry {
  id: string
  ts: number
  method: string
  url: string
  status: number | null
  durationMs: number | null
  size: number | null
  initiator: "fetch" | "xhr"
  requestHeaders?: Record<string, string>
  responseHeaders?: Record<string, string>
  requestBody?: string
  responseBody?: string
  error?: string
}

const SENTINEL = "__reprojs_patched"

function rid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
}

const REDACTED = "[redacted]"

/**
 * Headers as stored in a report. Same rule as the web SDK: only the values of
 * a short list of harmless headers survive (`redactHeaders` in
 * @reprojs/sdk-utils — content-type, accept, x-request-id, …), because a
 * denylist can never name every app's token header and a response's
 * Set-Cookie is a session. Every other header keeps its name with the value
 * replaced, so a report still shows that, say, an Authorization header was
 * sent. `denylist` is the host's own `redact.headerDenylist`; it wins over
 * the built-in list.
 */
function headersToMap(
  h: HeadersInit | undefined,
  kind: "request" | "response",
  denylist: string[],
): Record<string, string> {
  const raw: Record<string, string> = {}
  if (!h) return raw
  const add = (k: string, v: string) => {
    raw[k.toLowerCase()] = v
  }
  if (h instanceof Headers) {
    h.forEach((v: string, k: string) => add(k, v))
  } else if (Array.isArray(h)) {
    for (const pair of h as Array<[string, string]>) {
      const [k, v] = pair
      add(k, v)
    }
  } else {
    for (const [k, v] of Object.entries(h)) add(k, v)
  }
  const safe = new Map(Object.entries(redactHeaders(raw, kind)))
  const denied = new Set(denylist.map((k) => k.toLowerCase()))
  const out: Record<string, string> = {}
  for (const name of Object.keys(raw)) {
    const value = denied.has(name) ? undefined : safe.get(name)
    out[name] = value ?? REDACTED
  }
  return out
}

export interface NetworkCollector {
  start: () => void
  stop: () => void
  snapshot: () => NetworkEntry[]
  clear: () => void
}

export function createNetworkCollector(opts: {
  max: number
  captureBodies: boolean
  redact: { headerDenylist: string[]; bodyRedactKeys: string[] }
}): NetworkCollector {
  const buf = new RingBuffer<NetworkEntry>(opts.max)
  let originalFetch: typeof fetch | null = null
  let installed: typeof fetch | null = null

  function start() {
    const currentFetch = globalThis.fetch as typeof fetch & { [SENTINEL]?: boolean }
    if (currentFetch && !currentFetch[SENTINEL]) {
      originalFetch = currentFetch
      // Closed over, not read from `originalFetch` at call time: the wrapper
      // may outlive stop() inside another library's chain and must keep
      // calling through.
      const original = currentFetch
      const wrapped = ((input: RequestInfo | URL, init?: RequestInit) => {
        if (installed !== wrapped) return original(input as RequestInfo, init)
        const id = rid()
        const ts = Date.now()
        const method = (init?.method ?? "GET").toUpperCase()
        // Only the copy kept for the report is redacted; the request itself
        // goes out untouched below. Fail-open: an input this cannot read must
        // not stop the host app's request.
        let url = ""
        let requestHeaders: Record<string, string> = {}
        try {
          url = redactUrlSecrets(
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
          )
          requestHeaders = headersToMap(init?.headers, "request", opts.redact.headerDenylist)
        } catch {
          // fail-open
        }
        const t0 = Date.now()
        return original(input as RequestInfo, init).then(
          (res) => {
            const clen = Number(res.headers.get("content-length") ?? "NaN")
            try {
              buf.push({
                id,
                ts,
                method,
                url,
                status: res.status,
                durationMs: Date.now() - t0,
                size: Number.isNaN(clen) ? null : clen,
                initiator: "fetch",
                requestHeaders,
                responseHeaders: headersToMap(res.headers, "response", opts.redact.headerDenylist),
              })
            } catch {
              // fail-open
            }
            return res
          },
          (err: unknown) => {
            try {
              buf.push({
                id,
                ts,
                method,
                url,
                status: null,
                durationMs: Date.now() - t0,
                size: null,
                initiator: "fetch",
                requestHeaders,
                error: err instanceof Error ? err.message : String(err),
              })
            } catch {
              // fail-open
            }
            throw err
          },
        )
      }) as typeof fetch & { [SENTINEL]?: boolean }
      wrapped[SENTINEL] = true
      installed = wrapped
      globalThis.fetch = wrapped
    }
  }

  function stop() {
    // Only unwind when the global is still our wrapper. If another library
    // (Sentry, a polyfill) wrapped fetch after us, restoring the pre-Repro
    // fetch would rip its wrapper out; leaving ours in its chain is harmless
    // since the wrapper still calls through.
    if (originalFetch && globalThis.fetch === installed) {
      globalThis.fetch = originalFetch
    }
    originalFetch = null
    installed = null
  }

  return {
    start,
    stop,
    snapshot: () => buf.peek(),
    clear: () => buf.clear(),
  }
}
