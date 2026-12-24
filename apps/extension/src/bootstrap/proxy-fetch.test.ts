import { beforeAll, describe, expect, test } from "bun:test"
import { installFetchProxy } from "./proxy-fetch"

const ENDPOINT = "https://intake.test"
const PAGE_ORIGIN = "https://app.test"
// The proxy's own deadline only applies when the caller passes no signal.
// Shrink it so the "no signal" path can be exercised with real timers.
const PROXY_BASE_TIMEOUT_MS = 50

type Posted = { source?: string; type?: string; id?: string }

// Stand-in for the page's `window`: the proxy registers a message listener
// on it, posts requests through it, and the test plays the bridge by
// reading what was posted and dispatching a `response` message back.
class FakeWindow extends EventTarget {
  posted: Posted[] = []
  location = { origin: PAGE_ORIGIN, href: `${PAGE_ORIGIN}/` }
  postMessage(data: Posted): void {
    this.posted.push(data)
  }
  deliver(data: unknown): void {
    const event = new Event("message")
    Object.defineProperties(event, {
      source: { value: this },
      data: { value: data },
    })
    this.dispatchEvent(event)
  }
  // The proxy posts the request only after it has serialized the body, so
  // wait for a `request` message to appear past the given mark.
  async nextRequestId(after: number): Promise<string> {
    for (let i = 0; i < 200; i++) {
      const req = this.posted.slice(after).find((m) => m.type === "request")
      if (req?.id) return req.id
      await new Promise((r) => setTimeout(r, 1))
    }
    throw new Error("no request was posted")
  }
  abortsFor(id: string): Posted[] {
    return this.posted.filter((m) => m.type === "abort" && m.id === id)
  }
}

const win = new FakeWindow()
let proxiedFetch: typeof fetch

beforeAll(() => {
  Object.assign(globalThis, {
    window: win,
    location: win.location,
    fetch: async () => new Response("original fetch", { status: 599 }),
  })
  installFetchProxy(ENDPOINT, 1024 * 1024, PROXY_BASE_TIMEOUT_MS)
  proxiedFetch = globalThis.fetch
})

const PENDING = Symbol("pending")
async function settled<T>(p: Promise<T>, afterMs: number): Promise<T | typeof PENDING> {
  return Promise.race([
    p,
    new Promise<typeof PENDING>((r) => setTimeout(() => r(PENDING), afterMs)),
  ])
}

describe("fetch proxy deadline", () => {
  test("without a signal it times out with a TimeoutError and aborts the service-worker fetch", async () => {
    const mark = win.posted.length
    const p = proxiedFetch(`${ENDPOINT}/api/intake/reports`, { method: "POST", body: "hello" })
    const id = await win.nextRequestId(mark)
    let caught: unknown
    try {
      await p
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(DOMException)
    expect((caught as DOMException).name).toBe("TimeoutError")
    expect(win.abortsFor(id)).toHaveLength(1)
  })

  test("with a caller signal the SDK owns the deadline: no proxy timeout fires", async () => {
    const controller = new AbortController()
    const mark = win.posted.length
    const p = proxiedFetch(`${ENDPOINT}/api/intake/reports`, {
      method: "POST",
      body: "hello",
      signal: controller.signal,
    })
    const id = await win.nextRequestId(mark)
    // Well past the proxy's own base deadline and still waiting.
    expect(await settled(p, PROXY_BASE_TIMEOUT_MS * 4)).toBe(PENDING)
    expect(win.abortsFor(id)).toHaveLength(0)

    win.deliver({
      source: "repro-proxy",
      type: "response",
      id,
      ok: true,
      status: 201,
      statusText: "Created",
      bodyKind: "text",
      body: '{"id":"r1"}',
      contentType: "application/json",
    })
    const res = await p
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ id: "r1" })
  })

  test("aborting the caller signal rejects with the signal reason and aborts the service-worker fetch", async () => {
    const controller = new AbortController()
    const mark = win.posted.length
    const p = proxiedFetch(`${ENDPOINT}/api/intake/reports`, {
      method: "POST",
      body: "hello",
      signal: controller.signal,
    })
    const id = await win.nextRequestId(mark)
    controller.abort(new DOMException("The operation timed out.", "TimeoutError"))
    let caught: unknown
    try {
      await p
    } catch (err) {
      caught = err
    }
    expect((caught as DOMException).name).toBe("TimeoutError")
    expect(win.abortsFor(id)).toHaveLength(1)
  })
})

// The page-side check used to be `targetUrl.startsWith(endpointOrigin)`: a
// string prefix with no path check. The service worker refuses anything that
// is not exactly the intake origin under /api/intake/, and a refusal comes
// back to the page as a thrown TypeError — so every request the proxy grabs
// by mistake is a request the host app loses.
describe("which requests are proxied", () => {
  // The stand-in for the page's own fetch answers 599; a proxied request
  // posts a `request` message instead and never reaches it.
  async function goesToPageFetch(input: RequestInfo | URL, init?: RequestInit): Promise<boolean> {
    const mark = win.posted.length
    const res = await settled(proxiedFetch(input, init), 30)
    if (res === PENDING) return false
    return res.status === 599 && win.posted.length === mark
  }

  async function isProxied(input: RequestInfo | URL, init?: RequestInit): Promise<boolean> {
    const controller = new AbortController()
    const mark = win.posted.length
    const p = proxiedFetch(input, { ...init, signal: controller.signal })
    p.catch(() => undefined)
    try {
      await win.nextRequestId(mark)
      return true
    } catch {
      return false
    } finally {
      controller.abort()
    }
  }

  test("an intake request on the configured origin is proxied", async () => {
    expect(await isProxied(`${ENDPOINT}/api/intake/reports`, { method: "POST" })).toBe(true)
    expect(await isProxied(`${ENDPOINT}/api/intake/reports?x=1`, { method: "POST" })).toBe(true)
    expect(await isProxied(new URL(`${ENDPOINT}/api/intake/media`), { method: "POST" })).toBe(true)
    expect(await isProxied(new Request(`${ENDPOINT}/api/intake/reports`, { method: "POST" }))).toBe(
      true,
    )
  })

  // When a tester runs the widget on the dashboard itself, the page origin IS
  // the intake origin. Every API call the dashboard made was proxied, refused
  // by the worker and thrown.
  test("other paths on the intake origin go straight to the page's fetch", async () => {
    expect(await goesToPageFetch(`${ENDPOINT}/api/projects`)).toBe(true)
    expect(await goesToPageFetch(`${ENDPOINT}/`)).toBe(true)
    expect(await goesToPageFetch(`${ENDPOINT}/api/session`, { method: "POST" })).toBe(true)
  })

  test("a path that only starts like the intake path is not proxied", async () => {
    expect(await goesToPageFetch(`${ENDPOINT}/api/intake`)).toBe(true)
    expect(await goesToPageFetch(`${ENDPOINT}/api/intake-admin/reports`)).toBe(true)
    expect(await goesToPageFetch(`${ENDPOINT}/x/api/intake/reports`)).toBe(true)
  })

  // "http://localhost:3000" is a string prefix of "http://localhost:30000",
  // and "https://intake.test" of all of these.
  test("an origin that only starts like the intake origin is not proxied", async () => {
    expect(await goesToPageFetch("https://intake.testing/api/intake/reports")).toBe(true)
    expect(await goesToPageFetch("https://intake.test.other.tld/api/intake/reports")).toBe(true)
    expect(await goesToPageFetch("https://intake.test:8443/api/intake/reports")).toBe(true)
    expect(await goesToPageFetch("https://intake.test@other.tld/api/intake/reports")).toBe(true)
    expect(await goesToPageFetch("http://intake.test/api/intake/reports")).toBe(true)
  })

  test("the page's own relative requests are not proxied", async () => {
    // Resolves against https://app.test, which is not the intake origin.
    expect(await goesToPageFetch("/api/intake/reports", { method: "POST" })).toBe(true)
    expect(await goesToPageFetch("/api/todos")).toBe(true)
  })
})
