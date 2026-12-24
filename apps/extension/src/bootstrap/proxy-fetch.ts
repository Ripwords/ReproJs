// Runs in the page's MAIN world via chrome.scripting.executeScript({ func }).
// Must be self-contained — no imports — because executeScript serializes the
// function to a string before evaluating it inside the tab.
//
// Monkey-patches window.fetch so that any request to the intake API
// (/api/intake/*) on the extension's configured intake origin is routed
// through the extension service worker instead of going out from the page
// context. Every other request goes to the page's own fetch untouched. This sidesteps
// the page's Content-Security-Policy `connect-src`, which would otherwise
// refuse the SDK's report POST on CSP-strict apps.
//
// The proxy posts a repro-proxy message on window.postMessage, which is
// picked up by the ISOLATED-world bridge (apps/extension/src/bootstrap/
// bridge.ts), forwarded to the service worker over chrome.runtime.sendMessage,
// fetched there, and the response is relayed back.

// `maxRawBodyBytes` is computed by the service worker from lib/proxy-limits
// and passed in as an argument, because this function cannot import it.
//
// `timeoutBaseMs` is the proxy's own fallback deadline for callers that pass
// no AbortSignal (the SDK always does). It mirrors the SDK's intake deadline
// — 30 s + 10 s per MB of body, capped at 10 min — so the two never disagree
// about when an upload is dead. Tests shrink it to exercise the path.
export function installFetchProxy(
  endpointOrigin: string,
  maxRawBodyBytes: number,
  timeoutBaseMs: number = 30_000,
): void {
  const g = globalThis as unknown as {
    __REPRO_PROXY_INSTALLED__?: boolean
    __REPRO_PROXY_ORIGIN__?: string
    fetch: typeof fetch
  }
  if (g.__REPRO_PROXY_INSTALLED__) return
  g.__REPRO_PROXY_INSTALLED__ = true
  g.__REPRO_PROXY_ORIGIN__ = endpointOrigin

  const SOURCE = "repro-proxy"
  const originalFetch = g.fetch.bind(globalThis)
  const pending = new Map<string, (response: unknown) => void>()
  console.info("[repro-extension] fetch proxy installed for", endpointOrigin)

  window.addEventListener("message", (event) => {
    if (event.source !== window) return
    const data = event.data as { source?: string; type?: string; id?: string } | null
    if (!data || data.source !== SOURCE || data.type !== "response") return
    if (typeof data.id !== "string") return
    const resolver = pending.get(data.id)
    if (!resolver) return
    pending.delete(data.id)
    resolver(data)
  })

  // Nested helpers stay inside installFetchProxy because executeScript({func})
  // serializes the outer function to a string; references to module-scope
  // identifiers would be undefined when the serialized body runs in the page.
  // oxlint-disable-next-line eslint-plugin-unicorn/consistent-function-scoping
  function toBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer)
    let binary = ""
    const CHUNK = 0x8000
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)))
    }
    return btoa(binary)
  }

  // oxlint-disable-next-line eslint-plugin-unicorn/consistent-function-scoping
  function fromBase64(b64: string): ArrayBuffer {
    const binary = atob(b64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes.buffer
  }

  // Raw byte count of a body before base64 inflation. Strings count by
  // UTF-16 length, which is within a factor of the UTF-8 size and only has
  // to be a conservative estimate against a limit with headroom.
  // oxlint-disable-next-line eslint-plugin-unicorn/consistent-function-scoping
  function rawBodyBytes(body: BodyInit | null | undefined): number {
    if (body == null) return 0
    if (typeof body === "string") return body.length
    if (body instanceof ArrayBuffer) return body.byteLength
    if (ArrayBuffer.isView(body)) return body.byteLength
    if (body instanceof Blob) return body.size
    if (body instanceof FormData) {
      let total = 0
      for (const [name, value] of body.entries()) {
        total += name.length + (typeof value === "string" ? value.length : (value as Blob).size)
      }
      return total
    }
    if (body instanceof URLSearchParams) return body.toString().length
    return 0
  }

  // Same shape as uploadTimeoutMs in packages/core/src/intake-client.ts.
  // oxlint-disable-next-line eslint-plugin-unicorn/consistent-function-scoping
  function proxyTimeoutMs(rawBytes: number): number {
    const PER_MB_MS = 10_000
    const MAX_MS = 600_000
    const mb = Math.max(0, rawBytes) / 1_048_576
    return Math.min(MAX_MS, Math.round(timeoutBaseMs + mb * PER_MB_MS))
  }

  async function serializeBody(body: BodyInit | null | undefined): Promise<unknown> {
    if (body == null) return { kind: "none" }
    if (typeof body === "string") return { kind: "text", value: body }
    if (body instanceof ArrayBuffer) return { kind: "bytes", b64: toBase64(body) }
    if (body instanceof Blob) {
      return { kind: "bytes", b64: toBase64(await body.arrayBuffer()), contentType: body.type }
    }
    if (body instanceof FormData) {
      const entries: unknown[] = []
      for (const [name, value] of body.entries()) {
        if (typeof value === "string") {
          entries.push({ kind: "string", name, value })
        } else {
          const blob = value as Blob
          entries.push({
            kind: "blob",
            name,
            type: blob.type,
            filename: (blob as File).name ?? null,
            b64: toBase64(await blob.arrayBuffer()),
          })
        }
      }
      return { kind: "formData", entries }
    }
    // URLSearchParams and ReadableStream fall back to text; our intake never
    // sends a stream body.
    return { kind: "text", value: String(body) }
  }

  g.fetch = async function proxiedFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    let target: URL
    try {
      target = new URL(rawUrl, location.href)
    } catch {
      return originalFetch(input, init)
    }
    // Proxy only what the service worker will accept: the exact intake origin
    // and a path under /api/intake/ (same two checks as proxy-handler.ts).
    // Compare parsed origins, never string prefixes — "http://localhost:3000"
    // is a prefix of "http://localhost:30000" and of
    // "http://localhost:3000.other.tld". And when the page itself is served
    // from the intake origin, its own API calls must pass through untouched:
    // the worker would refuse them and the app would see a thrown TypeError.
    if (target.origin !== endpointOrigin || !target.pathname.startsWith("/api/intake/")) {
      return originalFetch(input, init)
    }
    const targetUrl = target.href
    console.info("[repro-extension] proxying fetch →", targetUrl)

    // The SDK passes a timeout signal scaled to the payload (30 s + 10 s per
    // MB). Forward it: without that the SDK's timeout only rejected the
    // page-side promise while the service worker kept uploading, so a retry
    // produced a duplicate report. When a signal is present it owns the
    // deadline outright — the proxy adds no timer of its own, because a
    // shorter fixed one would reject big uploads early with a different
    // error while the service-worker request ran to completion anyway.
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    if (signal?.aborted) {
      throw signal.reason instanceof Error
        ? signal.reason
        : new DOMException("The operation was aborted.", "AbortError")
    }

    const method = init?.method ?? (input instanceof Request ? input.method : "GET")
    const headersInit = init?.headers ?? (input instanceof Request ? input.headers : undefined)
    const headers: Record<string, string> = {}
    if (headersInit) {
      const h = new Headers(headersInit)
      h.forEach((value, key) => {
        headers[key] = value
      })
    }

    let bodyInit: BodyInit | null | undefined = init?.body
    if (bodyInit == null && input instanceof Request) {
      try {
        bodyInit = await input.clone().arrayBuffer()
      } catch {
        bodyInit = null
      }
    }
    // Chrome caps runtime.sendMessage payloads; a body that would blow past
    // it after base64 inflation dies inside the bridge with an unhelpful
    // error and a hang until the deadline. Hand it to the page's real fetch instead — on a
    // CSP-strict host that may be blocked too, but then the SDK sees a
    // normal, immediate network error rather than a silent stall.
    const rawBytes = rawBodyBytes(bodyInit)
    if (rawBytes > maxRawBodyBytes) {
      console.warn(
        `[repro-extension] request body is ${rawBytes} bytes, above the ${maxRawBodyBytes}-byte proxy limit; sending through the page's own fetch instead (CSP connect-src may block it)`,
      )
      return originalFetch(input, init)
    }
    const body = await serializeBody(bodyInit ?? null)

    // The service worker will override the browser's Origin header (which
    // would otherwise be chrome-extension://<id>) to the page's real origin
    // so the intake's allowlist check behaves the same as when the SDK
    // posts directly. `location.origin` is the MAIN-world document's own
    // origin — the one the tester configured.
    // crypto.randomUUID() instead of a time+counter id — unpredictable ids
    // make it harder for a hostile MAIN-world script to race the response
    // handler by pre-registering a matching id. Residual risk (any script
    // on the page can still passively snoop repro-proxy-response messages)
    // is bounded by F1's SW-side URL gating: the only data broadcast over
    // this channel is the intake response body, which contains only the
    // new report ID and not sensitive data.
    const id = crypto.randomUUID()
    const request = {
      source: SOURCE,
      type: "request",
      id,
      url: targetUrl,
      method,
      headers,
      body,
      pageOrigin: location.origin,
    }

    const response = await new Promise<{
      ok: boolean
      status: number
      statusText: string
      bodyKind: "text" | "bytes" | "none"
      body: string | null
      contentType?: string
      error?: string
      fallback?: boolean
    }>((resolve, reject) => {
      // Tell the service worker to cancel the in-flight fetch too; otherwise
      // the upload keeps running after the page side gave up, lands on the
      // server, and the user's retry files a duplicate report.
      function abortServiceWorkerFetch(): void {
        pending.delete(id)
        window.postMessage({ source: SOURCE, type: "abort", id }, window.location.origin)
      }
      // Only callers without a signal get the proxy's own deadline. A
      // DOMException named TimeoutError is what AbortSignal.timeout() throws,
      // so the SDK's isAbortError maps it to its friendly timeout copy.
      const timeout: ReturnType<typeof setTimeout> | null = signal
        ? null
        : setTimeout(() => {
            abortServiceWorkerFetch()
            reject(
              new DOMException(
                "repro proxy: timed out waiting for the service worker",
                "TimeoutError",
              ),
            )
          }, proxyTimeoutMs(rawBytes))
      function onAbort(): void {
        if (timeout !== null) clearTimeout(timeout)
        abortServiceWorkerFetch()
        reject(
          signal?.reason instanceof Error
            ? signal.reason
            : new DOMException("The operation was aborted.", "AbortError"),
        )
      }
      signal?.addEventListener("abort", onAbort, { once: true })
      pending.set(id, (msg) => {
        if (timeout !== null) clearTimeout(timeout)
        signal?.removeEventListener("abort", onAbort)
        resolve(
          msg as {
            ok: boolean
            status: number
            statusText: string
            bodyKind: "text" | "bytes" | "none"
            body: string | null
            contentType?: string
            error?: string
            fallback?: boolean
          },
        )
      })
      window.postMessage(request, window.location.origin)
    })

    if (response.fallback) {
      // The bridge could not reach the service worker (extension reloaded
      // or updated underneath this page). The proxy is dead for the rest of
      // this document's life; the page's own fetch is the only route left.
      console.warn(
        `[repro-extension] ${response.error ?? "bridge unavailable"}; sending through the page's own fetch instead (CSP connect-src may block it)`,
      )
      return originalFetch(input, init)
    }
    if (response.error) {
      throw new TypeError(`repro proxy: ${response.error}`)
    }

    let responseBody: BodyInit | null = null
    if (response.bodyKind === "text" && typeof response.body === "string") {
      responseBody = response.body
    } else if (response.bodyKind === "bytes" && typeof response.body === "string") {
      responseBody = fromBase64(response.body)
    }

    return new Response(responseBody, {
      status: response.status,
      statusText: response.statusText,
      headers: response.contentType ? { "content-type": response.contentType } : undefined,
    })
  }
}
