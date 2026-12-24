import { expect, test } from "bun:test"
import { postReport, uploadTimeoutMs, type IntakeInput } from "./intake-client"
import type { ResolvedConfig } from "./config"

interface FakeRequest {
  url: string
  init: RequestInit | undefined
}

function installFakeFetch(response: { status: number; body: unknown }): {
  calls: FakeRequest[]
  restore: () => void
} {
  const calls: FakeRequest[] = []
  const original = globalThis.fetch
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify(response.body), { status: response.status })
  }
  globalThis.fetch = fakeFetch as typeof fetch
  return {
    calls,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

const fakeConfig: ResolvedConfig = {
  endpoint: "https://example.com",
  projectKey: "rp_pk_ABCDEF1234567890abcdef12",
  position: "bottom-right",
  launcher: true,
  metadata: undefined,
  replay: undefined,
  screenshot: undefined,
  hotkey: undefined,
  fields: { relatedIssue: false },
}

const fakeContext: IntakeInput["context"] = {
  source: "web",
  pageUrl: "https://example.com",
  userAgent: "test-agent",
  viewport: { w: 1280, h: 800 },
  timestamp: new Date().toISOString(),
}

test("postReport serializes attachments as attachment[N] parts", async () => {
  const fake = installFakeFetch({ status: 201, body: { id: "r1" } })
  try {
    const att = {
      id: "a",
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
      filename: "foo.png",
      mime: "image/png",
      size: 3,
      isImage: true,
    }
    const result = await postReport(fakeConfig, {
      title: "t",
      description: "",
      context: fakeContext,
      attachments: [att],
    })
    expect(result.ok).toBe(true)
    const body = fake.calls[0]?.init?.body as FormData
    expect(body.has("attachment[0]")).toBe(true)
    const file = body.get("attachment[0]") as File
    expect(file.name).toBe("foo.png")
    expect(file.type).toBe("image/png")
  } finally {
    fake.restore()
  }
})

test("postReport without attachments produces a body without attachment[N] keys", async () => {
  const fake = installFakeFetch({ status: 201, body: { id: "r1" } })
  try {
    await postReport(fakeConfig, {
      title: "t",
      description: "",
      context: fakeContext,
    })
    const body = fake.calls[0]?.init?.body as FormData
    for (const key of body.keys()) expect(key).not.toMatch(/^attachment\[/)
  } finally {
    fake.restore()
  }
})

test("postReport serializes media as media[N] parts + an aligned mediaMeta and no screenshot part", async () => {
  const fake = installFakeFetch({ status: 201, body: { id: "r1" } })
  try {
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })
    const video = new Blob([new Uint8Array([4, 5, 6, 7])], { type: "video/webm" })
    const result = await postReport(fakeConfig, {
      title: "t",
      description: "",
      context: fakeContext,
      media: [
        { blob: image, mime: "image/png", kind: "image" },
        {
          blob: video,
          mime: "video/webm",
          kind: "video",
          durationMs: 5000,
          trim: { startMs: 1000, endMs: 4000 },
        },
      ],
    })
    expect(result.ok).toBe(true)
    const body = fake.calls[0]?.init?.body as FormData

    // No legacy screenshot part is emitted by the new client.
    expect(body.has("screenshot")).toBe(false)

    const m0 = body.get("media[0]") as File
    const m1 = body.get("media[1]") as File
    expect(m0).toBeInstanceOf(File)
    expect(m1).toBeInstanceOf(File)
    expect(m0.type).toBe("image/png")
    expect(m0.name).toBe("media-0.png")
    expect(m1.type).toBe("video/webm")
    expect(m1.name).toBe("media-1.webm")

    const metaBlob = body.get("mediaMeta") as Blob
    expect(metaBlob).toBeInstanceOf(Blob)
    const meta = JSON.parse(await metaBlob.text()) as unknown[]
    expect(meta).toEqual([
      { kind: "image", mime: "image/png" },
      {
        kind: "video",
        mime: "video/webm",
        durationMs: 5000,
        trim: { startMs: 1000, endMs: 4000 },
      },
    ])
  } finally {
    fake.restore()
  }
})

test("postReport still posts when AbortSignal.timeout is unavailable (Safari < 16)", async () => {
  const fake = installFakeFetch({ status: 201, body: { id: "r1" } })
  const original = AbortSignal.timeout
  ;(AbortSignal as { timeout?: unknown }).timeout = undefined
  try {
    const result = await postReport(fakeConfig, {
      title: "t",
      description: "",
      context: fakeContext,
    })
    expect(result.ok).toBe(true)
    expect(fake.calls[0]?.init?.signal).toBeInstanceOf(AbortSignal)
  } finally {
    AbortSignal.timeout = original
    fake.restore()
  }
})

test("uploadTimeoutMs scales with payload size: 30 s base + 10 s per MB, capped at 10 min", () => {
  const MB = 1_048_576
  expect(uploadTimeoutMs(0)).toBe(30_000)
  expect(uploadTimeoutMs(MB)).toBe(40_000)
  expect(uploadTimeoutMs(50 * MB)).toBe(530_000)
  expect(uploadTimeoutMs(100 * MB)).toBe(600_000)
})

test("postReport maps an aborted (timed-out) upload to a human message", async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new DOMException("The operation was aborted.", "AbortError")
  }) as typeof fetch
  try {
    const result = await postReport(fakeConfig, {
      title: "t",
      description: "",
      context: fakeContext,
    })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("unreachable")
    expect(result.message).toBe("Upload timed out — check your connection and try again")
  } finally {
    globalThis.fetch = original
  }
})

function sentKey(call: FakeRequest | undefined): string | null {
  return new Headers(call?.init?.headers).get("idempotency-key")
}

test("postReport sends the caller's Idempotency-Key, so a resend of the same report is deduplicated", async () => {
  const fake = installFakeFetch({ status: 503, body: { statusMessage: "try later" } })
  try {
    const input = { title: "t", description: "", context: fakeContext, idempotencyKey: "key-123" }
    await postReport(fakeConfig, input) // first try fails
    await postReport(fakeConfig, input) // manual resend
    expect(fake.calls.map(sentKey)).toEqual(["key-123", "key-123"])
  } finally {
    fake.restore()
  }
})

test("postReport generates a key when the caller gives none, different per report", async () => {
  const fake = installFakeFetch({ status: 201, body: { id: "r1" } })
  try {
    await postReport(fakeConfig, { title: "a", description: "", context: fakeContext })
    await postReport(fakeConfig, { title: "b", description: "", context: fakeContext })
    const [k1, k2] = fake.calls.map(sentKey)
    expect(k1).toBeTruthy()
    expect(k2).toBeTruthy()
    expect(k1).not.toBe(k2)
  } finally {
    fake.restore()
  }
})

test("postReport generates a key even without crypto.randomUUID (insecure http pages)", async () => {
  const fake = installFakeFetch({ status: 201, body: { id: "r1" } })
  const c = globalThis.crypto as { randomUUID?: unknown }
  const saved = c.randomUUID
  c.randomUUID = undefined
  try {
    const result = await postReport(fakeConfig, {
      title: "a",
      description: "",
      context: fakeContext,
    })
    expect(result.ok).toBe(true)
    expect(sentKey(fake.calls[0])?.length).toBeGreaterThan(8)
  } finally {
    c.randomUUID = saved
    fake.restore()
  }
})

test("a dashboard whose CORS preflight rejects the header still receives the report (retry without it)", async () => {
  // Older self-hosted dashboards only allow Content-Type in the preflight;
  // the browser then fails the request with a TypeError before sending it.
  const calls: FakeRequest[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    if (new Headers(init?.headers).has("idempotency-key")) throw new TypeError("Failed to fetch")
    return new Response(JSON.stringify({ id: "r1" }), { status: 201 })
  }) as typeof fetch
  const oldDashboard = { ...fakeConfig, endpoint: "https://old-dashboard.example" }
  try {
    const first = await postReport(oldDashboard, {
      title: "a",
      description: "",
      context: fakeContext,
    })
    expect(first.ok).toBe(true)
    expect(calls.map(sentKey).map(Boolean)).toEqual([true, false])
    // Remembered for this endpoint: later reports skip the doomed attempt.
    await postReport(oldDashboard, { title: "b", description: "", context: fakeContext })
    expect(calls.length).toBe(3)
    expect(sentKey(calls[2])).toBeNull()
  } finally {
    globalThis.fetch = original
  }
})

test("when the network is really down, the failure is reported and the key is kept for the next try", async () => {
  const calls: FakeRequest[] = []
  const original = globalThis.fetch
  let online = false
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    if (!online) throw new TypeError("Failed to fetch")
    return new Response(JSON.stringify({ id: "r1" }), { status: 201 })
  }) as typeof fetch
  const cfg = { ...fakeConfig, endpoint: "https://flaky.example" }
  const input = { title: "a", description: "", context: fakeContext, idempotencyKey: "k-offline" }
  try {
    const failed = await postReport(cfg, input)
    expect(failed).toEqual({ ok: false, status: 0, message: "Failed to fetch" })
    online = true
    const ok = await postReport(cfg, input)
    expect(ok.ok).toBe(true)
    // Offline must not be mistaken for "header unsupported".
    expect(sentKey(calls[calls.length - 1])).toBe("k-offline")
  } finally {
    globalThis.fetch = original
  }
})
