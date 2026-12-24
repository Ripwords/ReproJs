import { describe, expect, test, beforeAll } from "bun:test"

beforeAll(async () => {
  const { Window } = await import("happy-dom")
  const win = new Window({ url: "http://localhost:4000/app?x=1" })
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    location: win.location,
    navigator: win.navigator,
  })
})

import { ReportContext, ReporterIdentity } from "@reprojs/shared"
import { gatherContext, sanitizeReporter } from "./context"

describe("gatherContext", () => {
  test("captures core page + viewport + timestamp", () => {
    const ctx = gatherContext(null, undefined)
    expect(ctx.pageUrl).toBe("http://localhost:4000/app?x=1")
    expect(typeof ctx.userAgent).toBe("string")
    expect(ctx.viewport.w).toBeGreaterThan(0)
    expect(ctx.viewport.h).toBeGreaterThan(0)
    expect(ctx.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(ctx.reporter).toBeUndefined()
    expect(ctx.metadata).toBeUndefined()
  })

  test("includes reporter when provided", () => {
    const ctx = gatherContext({ email: "u@example.com", name: "U" }, undefined)
    expect(ctx.reporter).toEqual({ email: "u@example.com", name: "U" })
  })

  test("includes metadata when provided", () => {
    const ctx = gatherContext(null, { plan: "pro", seats: 5 })
    expect(ctx.metadata).toEqual({ plan: "pro", seats: 5 })
  })

  test("includes systemInfo and cookies when extras provided", () => {
    const ctx = gatherContext(null, undefined, {
      systemInfo: {
        userAgent: "x",
        platform: "y",
        language: "en",
        timezone: "UTC",
        timezoneOffset: 0,
        viewport: { w: 1, h: 1 },
        screen: { w: 1, h: 1 },
        dpr: 1,
        online: true,
        pageUrl: "http://x/",
        timestamp: "2026-01-01T00:00:00Z",
      },
      cookies: [{ name: "a", value: "1" }],
    })
    expect(ctx.systemInfo?.userAgent).toBe("x")
    expect(ctx.cookies).toEqual([{ name: "a", value: "1" }])
  })
  test("over-long page URL and user agent are cut to what the intake schema accepts", () => {
    const g = globalThis as unknown as {
      location: { href: string }
      navigator: { userAgent: string }
    }
    const saved = { location: g.location, navigator: g.navigator }
    g.location = { href: `https://app.example.com/search?q=${"a".repeat(5_000)}` }
    g.navigator = { userAgent: `Mozilla/5.0 ${"x".repeat(3_000)}` }
    try {
      const ctx = gatherContext(null, undefined)
      expect(ctx.pageUrl.startsWith("https://app.example.com/search?q=aaa")).toBe(true)
      expect(ctx.userAgent.startsWith("Mozilla/5.0 xxx")).toBe(true)
      // The server validates with this schema and answers 400 on failure.
      expect(ReportContext.safeParse(ctx).success).toBe(true)
    } finally {
      g.location = saved.location
      g.navigator = saved.navigator
    }
  })
})

describe("sanitizeReporter", () => {
  test("keeps a valid identity untouched", () => {
    const r = { userId: "u1", email: "Jane.Doe+tag@mail.example.co.uk", name: "Jane" }
    expect(sanitizeReporter(r)).toEqual(r)
    expect(sanitizeReporter(null)).toBeNull()
  })

  test("drops an email the server would reject but keeps the rest of the identity", () => {
    const bad = [
      "",
      "   ",
      "not-an-email",
      "a@b",
      "user@localhost",
      "@example.com",
      "user@",
      "two@@example.com",
      "sp ace@example.com",
      "dot..dot@example.com",
      ".lead@example.com",
      "user@example.com ",
      "jösé@example.com",
    ]
    const warn = console.warn
    console.warn = () => {}
    try {
      for (const email of bad) {
        const out = sanitizeReporter({ userId: "u1", email, name: "Jane" })
        expect(out).toEqual({ userId: "u1", name: "Jane" })
      }
    } finally {
      console.warn = warn
    }
  })

  test("whatever comes out is accepted by the server-side ReporterIdentity schema", () => {
    const samples = [
      "ok@example.com",
      "a_b-c+d@sub.example.io",
      "o'brien@example.com",
      "UPPER@EXAMPLE.COM",
      "x@y.z",
      "trailing.@example.com",
      "a@-bad.com",
      "a@b.c0m",
      "",
    ]
    const warn = console.warn
    console.warn = () => {}
    try {
      for (const email of samples) {
        const out = sanitizeReporter({ email, name: "n".repeat(500) })
        expect(ReporterIdentity.safeParse(out).success).toBe(true)
        // …and we do not throw away addresses the server would have taken.
        if (ReporterIdentity.safeParse({ email }).success) expect(out?.email).toBe(email)
      }
    } finally {
      console.warn = warn
    }
  })

  test("non-string email from untyped host code is dropped, not sent", () => {
    const warn = console.warn
    console.warn = () => {}
    try {
      const out = sanitizeReporter({ email: 42 as unknown as string, userId: "u1" })
      expect(out).toEqual({ userId: "u1" })
    } finally {
      console.warn = warn
    }
  })
})
