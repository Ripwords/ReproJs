import { describe, expect, test } from "bun:test"
import {
  canAddConfig,
  intakeOriginOf,
  permissionsToRevoke,
  validateConfigInput,
  withPermissionStatus,
} from "./config-rules"
import type { ConfigInput } from "../types"
import type { Config } from "../types"

const cfg = (
  id: string,
  origin: string,
  intakeEndpoint = "https://repro.example.com/dashboard",
): Config => ({
  id,
  label: id,
  origin,
  projectKey: "rp_pk_aaaaaaaaaaaaaaaaaaaaaaaa",
  intakeEndpoint,
  relatedIssueField: true,
  createdAt: 0,
})

describe("permissionsToRevoke", () => {
  test("revokes the page origin when nothing else uses it", () => {
    const removed = cfg("a", "https://a.example")
    const remaining = [cfg("b", "https://b.example")]
    expect(permissionsToRevoke(removed, remaining)).toEqual(["https://a.example"])
  })

  test("keeps the page origin when another config shares it", () => {
    const removed = cfg("a", "https://a.example")
    const remaining = [cfg("a2", "https://a.example"), cfg("b", "https://b.example")]
    expect(permissionsToRevoke(removed, remaining)).toEqual([])
  })

  test("keeps the page origin when another config posts to it as its intake host", () => {
    // Tester runs the dashboard itself through the extension; a second
    // config on another site uploads to that same dashboard.
    const removed = cfg("dash", "https://repro.example.com")
    const remaining = [cfg("site", "https://site.example", "https://repro.example.com")]
    expect(permissionsToRevoke(removed, remaining)).toEqual([])
  })

  test("never revokes the intake origin", () => {
    const removed = cfg("a", "https://a.example", "https://repro.example.com")
    expect(permissionsToRevoke(removed, [])).toEqual(["https://a.example"])
  })
})

describe("canAddConfig", () => {
  test("rejects a second config for an origin that already has one", () => {
    const result = canAddConfig("https://a.example", [cfg("a", "https://a.example")])
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain("https://a.example")
  })

  test("accepts a new origin", () => {
    expect(canAddConfig("https://c.example", [cfg("a", "https://a.example")])).toEqual({ ok: true })
  })

  test("treats origins as exact strings — a different port is a different origin", () => {
    expect(canAddConfig("http://localhost:3001", [cfg("a", "http://localhost:3000")])).toEqual({
      ok: true,
    })
  })
})

const input = (over: Partial<ConfigInput> = {}): ConfigInput => ({
  label: "staging",
  origin: "https://staging.acme.com",
  projectKey: "rp_pk_aaaaaaaaaaaaaaaaaaaaaaaa",
  intakeEndpoint: "https://feedback.example.com",
  relatedIssueField: true,
  ...over,
})

describe("validateConfigInput", () => {
  test("accepts http and https intake endpoints, with or without a path", () => {
    expect(validateConfigInput(input())).toBeNull()
    expect(validateConfigInput(input({ intakeEndpoint: "http://localhost:3003" }))).toBeNull()
    expect(
      validateConfigInput(input({ intakeEndpoint: "https://feedback.example.com/base/" })),
    ).toBeNull()
  })

  // `new URL("localhost:3003")` does not throw: it parses as scheme
  // "localhost:" with origin "null". That value used to be saved, and every
  // chrome.permissions call for "null/*" then rejected, which hung the form
  // on "Saving…" and emptied the list for good.
  test("rejects host:port without a scheme and says what to add", () => {
    const message = validateConfigInput(input({ intakeEndpoint: "localhost:3003" }))
    expect(message).toContain("http:// or https://")
  })

  test("rejects a bare host and says what to add", () => {
    const message = validateConfigInput(input({ intakeEndpoint: "feedback.example.com" }))
    expect(message).toContain("http:// or https://")
  })

  test("rejects other schemes and empty values", () => {
    for (const intakeEndpoint of ["ftp://feedback.example.com", "file:///tmp/x", "https://", ""]) {
      expect(validateConfigInput(input({ intakeEndpoint }))).toContain("http:// or https://")
    }
  })

  test("still checks label, project key and origin", () => {
    expect(validateConfigInput(input({ label: "  " }))).toContain("Label")
    expect(validateConfigInput(input({ projectKey: "rp_pk_short" }))).toContain("Project key")
    expect(validateConfigInput(input({ origin: "staging.acme.com" }))).toContain("Origin")
    expect(validateConfigInput(input({ origin: "ftp://staging.acme.com" }))).toContain("Origin")
    expect(validateConfigInput(input({ origin: "https://staging.acme.com/app" }))).toContain(
      "no path",
    )
  })
})

describe("intakeOriginOf", () => {
  test("returns the origin of an http(s) endpoint", () => {
    expect(intakeOriginOf("https://feedback.example.com/base")).toBe("https://feedback.example.com")
    expect(intakeOriginOf("http://localhost:3003")).toBe("http://localhost:3003")
  })

  test('returns null instead of the string "null" for anything else', () => {
    expect(intakeOriginOf("localhost:3003")).toBeNull()
    expect(intakeOriginOf("feedback.example.com")).toBeNull()
    expect(intakeOriginOf("")).toBeNull()
  })
})

const granted = (origins: string[]) => async (origin: string) => origins.includes(origin)

describe("withPermissionStatus", () => {
  test("granted needs both the page origin and the intake origin", async () => {
    const configs = [
      cfg("both", "https://a.example", "https://repro.example.com"),
      cfg("page-only", "https://b.example", "https://other.example.com"),
      cfg("intake-only", "https://c.example", "https://repro.example.com"),
    ]
    const out = await withPermissionStatus(
      configs,
      granted(["https://a.example", "https://b.example", "https://repro.example.com"]),
    )
    expect(out.map((c) => [c.id, c.permission])).toEqual([
      ["both", "granted"],
      ["page-only", "pending"],
      ["intake-only", "pending"],
    ])
  })

  // One bad saved config used to reject the whole Promise.all, so the popup
  // showed an empty list and the bad config could not be removed.
  test("a config with an unusable intake endpoint is listed as invalid and never checked", async () => {
    const asked: string[] = []
    const out = await withPermissionStatus(
      [cfg("bad", "https://a.example", "localhost:3003"), cfg("good", "https://b.example")],
      async (origin) => {
        asked.push(origin)
        if (!origin.startsWith("http")) throw new Error(`Invalid match pattern ${origin}/*`)
        return true
      },
    )
    expect(out.map((c) => [c.id, c.permission])).toEqual([
      ["bad", "invalid"],
      ["good", "granted"],
    ])
    expect(asked).not.toContain("null")
  })

  test("a permission check that throws marks only that config as pending", async () => {
    const out = await withPermissionStatus(
      [cfg("boom", "https://a.example"), cfg("fine", "https://b.example")],
      async (origin) => {
        if (origin === "https://a.example") throw new Error("permissions API failed")
        return true
      },
    )
    expect(out.map((c) => [c.id, c.permission])).toEqual([
      ["boom", "pending"],
      ["fine", "granted"],
    ])
  })

  test("keeps every field of the config", async () => {
    const [only] = await withPermissionStatus([cfg("a", "https://a.example")], granted([]))
    expect(only).toEqual({ ...cfg("a", "https://a.example"), permission: "pending" })
  })
})
