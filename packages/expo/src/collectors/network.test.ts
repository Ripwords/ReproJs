import { test, expect, beforeEach, afterEach } from "bun:test"
import { createNetworkCollector } from "./network"

let originalFetch: typeof fetch

beforeEach(() => {
  originalFetch = globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

test("records a fetch call with method, URL, status, duration", async () => {
  const c = createNetworkCollector({
    max: 10,
    captureBodies: false,
    redact: { headerDenylist: [], bodyRedactKeys: [] },
  })

  globalThis.fetch = (async () => {
    return new Response("ok", { status: 200, headers: { "content-length": "2" } })
  }) as unknown as typeof fetch

  c.start()
  const res = await fetch("https://api.test/x", { method: "POST" })
  expect(res.status).toBe(200)

  const entries = c.snapshot()
  expect(entries).toHaveLength(1)
  expect(entries[0]?.method).toBe("POST")
  expect(entries[0]?.url).toBe("https://api.test/x")
  expect(entries[0]?.status).toBe(200)
  expect(entries[0]?.durationMs).toBeGreaterThanOrEqual(0)
  expect(entries[0]?.initiator).toBe("fetch")
  c.stop()
})

test("records fetch failures as entries with error", async () => {
  const c = createNetworkCollector({
    max: 10,
    captureBodies: false,
    redact: { headerDenylist: [], bodyRedactKeys: [] },
  })

  globalThis.fetch = (async () => {
    throw new Error("network down")
  }) as unknown as typeof fetch

  c.start()
  await expect(fetch("https://api.test/fail")).rejects.toThrow("network down")

  const entries = c.snapshot()
  expect(entries[0]?.error).toContain("network down")
  expect(entries[0]?.status).toBeNull()
  c.stop()
})

test("redacts denylisted request headers", async () => {
  const c = createNetworkCollector({
    max: 10,
    captureBodies: false,
    redact: { headerDenylist: ["authorization"], bodyRedactKeys: [] },
  })

  globalThis.fetch = (async () => new Response("ok", { status: 200 })) as unknown as typeof fetch

  c.start()
  await fetch("https://api.test/x", {
    headers: { Authorization: "secret", "Content-Type": "application/json" },
  })

  const entry = c.snapshot()[0]
  expect(entry?.requestHeaders?.authorization).toBe("[redacted]")
  expect(entry?.requestHeaders?.["content-type"]).toBe("application/json")
  c.stop()
})

// A denylist cannot name every app's token header. Only the values of the
// headers the web SDK also treats as safe are kept; any other header keeps
// its name (useful: "this request was authenticated") and loses its value.
test("the value of a header nobody listed is not stored", async () => {
  const c = createNetworkCollector({
    max: 10,
    captureBodies: false,
    redact: { headerDenylist: ["authorization", "cookie", "x-api-key"], bodyRedactKeys: [] },
  })
  globalThis.fetch = (async () => new Response("ok", { status: 200 })) as unknown as typeof fetch

  c.start()
  await fetch("https://api.test/x", {
    headers: [
      ["X-Auth-Token", "tok_live_123"],
      ["X-Session", "sess_456"],
      ["Accept", "application/json"],
    ],
  })

  const entry = c.snapshot()[0]
  expect(entry?.requestHeaders).toEqual({
    "x-auth-token": "[redacted]",
    "x-session": "[redacted]",
    accept: "application/json",
  })
  expect(JSON.stringify(entry)).not.toContain("tok_live_123")
  expect(JSON.stringify(entry)).not.toContain("sess_456")
  c.stop()
})

test("Set-Cookie and other response secrets are not stored", async () => {
  const c = createNetworkCollector({
    max: 10,
    captureBodies: false,
    redact: { headerDenylist: ["authorization", "cookie", "x-api-key"], bodyRedactKeys: [] },
  })
  globalThis.fetch = (async () =>
    new Response("ok", {
      status: 200,
      headers: {
        "set-cookie": "sid=s3cr3t; HttpOnly",
        "x-refresh-token": "rt_789",
        "content-type": "text/plain",
        "retry-after": "3",
      },
    })) as unknown as typeof fetch

  c.start()
  await fetch("https://api.test/x")

  const entry = c.snapshot()[0]
  expect(entry?.responseHeaders?.["content-type"]).toBe("text/plain")
  expect(entry?.responseHeaders?.["retry-after"]).toBe("3")
  expect(entry?.responseHeaders?.["x-refresh-token"]).toBe("[redacted]")
  expect(JSON.stringify(entry)).not.toContain("s3cr3t")
  expect(JSON.stringify(entry)).not.toContain("rt_789")
  c.stop()
})

// The host's own denylist still wins, including over a header that is
// otherwise kept.
test("a configured denylist entry is redacted even when the header is normally kept", async () => {
  const c = createNetworkCollector({
    max: 10,
    captureBodies: false,
    redact: { headerDenylist: ["X-Request-Id"], bodyRedactKeys: [] },
  })
  globalThis.fetch = (async () =>
    new Response("ok", {
      status: 200,
      headers: { "x-request-id": "res-1", etag: "abc" },
    })) as unknown as typeof fetch

  c.start()
  await fetch("https://api.test/x", { headers: { "x-request-id": "req-1", accept: "*/*" } })

  const entry = c.snapshot()[0]
  expect(entry?.requestHeaders).toEqual({ "x-request-id": "[redacted]", accept: "*/*" })
  expect(entry?.responseHeaders?.["x-request-id"]).toBe("[redacted]")
  expect(entry?.responseHeaders?.etag).toBe("abc")
  c.stop()
})

test("tokens in the url are redacted for string, URL and Request inputs, and on failure", async () => {
  const c = createNetworkCollector({
    max: 10,
    captureBodies: false,
    redact: { headerDenylist: [], bodyRedactKeys: [] },
  })
  let fail = false
  const seen: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seen.push(
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
    )
    if (fail) throw new Error("network down")
    return new Response("ok", { status: 200 })
  }) as unknown as typeof fetch

  c.start()
  await fetch("https://api.test/a?access_token=AAA&page=1")
  await fetch(new URL("https://api.test/b?api_key=BBB"))
  await fetch(new Request("https://api.test/c?token=CCC"))
  fail = true
  await expect(fetch("https://api.test/d?password=DDD")).rejects.toThrow("network down")

  expect(c.snapshot().map((e) => e.url)).toEqual([
    "https://api.test/a?access_token=REDACTED&page=1",
    "https://api.test/b?api_key=REDACTED",
    "https://api.test/c?token=REDACTED",
    "https://api.test/d?password=REDACTED",
  ])
  // Only the log is redacted. The real request still carries the real url.
  expect(seen[0]).toBe("https://api.test/a?access_token=AAA&page=1")
  expect(seen[3]).toBe("https://api.test/d?password=DDD")
  c.stop()
})

// Sentry, Datadog, polyfills: anything that wraps fetch after Repro started
// would be ripped out by stop() restoring the pre-Repro fetch wholesale, with
// Repro's own wrapper still inside the other library's chain.
test("stop leaves a wrapper that another library installed after start in place", () => {
  const c = createNetworkCollector({
    max: 10,
    captureBodies: false,
    redact: { headerDenylist: [], bodyRedactKeys: [] },
  })
  c.start()
  const reproWrapper = globalThis.fetch
  const otherLibrary = ((...args: Parameters<typeof fetch>) =>
    reproWrapper(...args)) as typeof fetch
  globalThis.fetch = otherLibrary
  c.stop()
  expect(globalThis.fetch).toBe(otherLibrary)
})

test("stop restores the original fetch", () => {
  const original = globalThis.fetch
  const c = createNetworkCollector({
    max: 10,
    captureBodies: false,
    redact: { headerDenylist: [], bodyRedactKeys: [] },
  })
  c.start()
  expect(globalThis.fetch).not.toBe(original)
  c.stop()
  expect(globalThis.fetch).toBe(original)
})

// The collector sits in front of every request the host app makes.
test("an input the collector cannot read still reaches the real fetch", async () => {
  const c = createNetworkCollector({
    max: 10,
    captureBodies: false,
    redact: { headerDenylist: [], bodyRedactKeys: [] },
  })
  let reached = 0
  globalThis.fetch = (async () => {
    reached += 1
    return new Response("ok", { status: 200 })
  }) as unknown as typeof fetch

  c.start()
  // Neither a string, a URL nor a Request: there is no url to read.
  const res = await fetch({} as unknown as Request)
  expect(res.status).toBe(200)
  expect(reached).toBe(1)
  c.stop()
})
