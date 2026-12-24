// apps/dashboard/tests/lib/github-helpers.test.ts
import { describe, expect, test } from "bun:test"
import {
  buildIssueBody,
  computeBackoff,
  GITHUB_EMBED_SCREENSHOT_TTL_SECONDS,
  labelsFor,
  neutralizeUntrusted,
} from "../../server/lib/github-helpers"
import {
  buildSignedAttachmentUrl,
  verifyAttachmentToken,
} from "../../server/lib/signed-attachment-url"

describe("GITHUB_EMBED_SCREENSHOT_TTL_SECONDS", () => {
  const FIFTY_YEARS_SECONDS = 50 * 365 * 24 * 60 * 60

  test("is effectively permanent (GitHub issues never expire)", () => {
    // Regression: a 7-day TTL meant every issue older than a week rendered a
    // broken image once GitHub's Camo proxy re-fetched the screenshot.
    expect(GITHUB_EMBED_SCREENSHOT_TTL_SECONDS).toBeGreaterThanOrEqual(FIFTY_YEARS_SECONDS)
  })

  test("a token minted with it stays valid far beyond the old 7-day window", () => {
    const SECRET = "test-secret-0123456789abcdef"
    const url = buildSignedAttachmentUrl({
      baseUrl: "https://dash.example.com",
      projectId: "p1",
      reportId: "r1",
      kind: "screenshot",
      secret: SECRET,
      ttlSeconds: GITHUB_EMBED_SCREENSHOT_TTL_SECONDS,
    })
    const expiresAt = Number(new URL(url).searchParams.get("expires"))
    const token = new URL(url).searchParams.get("token") ?? ""

    // Expiry must land well past a week from now.
    const eightDays = Math.floor(Date.now() / 1000) + 8 * 24 * 60 * 60
    expect(expiresAt).toBeGreaterThan(eightDays)

    expect(
      verifyAttachmentToken({
        secret: SECRET,
        projectId: "p1",
        reportId: "r1",
        kind: "screenshot",
        expiresAt,
        token,
      }),
    ).toBe(true)
  })
})

describe("computeBackoff", () => {
  test("attempt 1 → 10 seconds", () => {
    expect(computeBackoff(1)).toBe(10_000)
  })
  test("attempt 2 → 30 seconds", () => {
    expect(computeBackoff(2)).toBe(30_000)
  })
  test("attempt 3 → 2 minutes", () => {
    expect(computeBackoff(3)).toBe(120_000)
  })
  test("attempt 4 → 10 minutes", () => {
    expect(computeBackoff(4)).toBe(600_000)
  })
  test("attempt 5 → 1 hour", () => {
    expect(computeBackoff(5)).toBe(3_600_000)
  })
  test("attempts > 5 cap at 1 hour", () => {
    expect(computeBackoff(99)).toBe(3_600_000)
  })
  test("attempts < 1 treated as 1", () => {
    expect(computeBackoff(0)).toBe(10_000)
  })
})

describe("labelsFor", () => {
  test("combines defaults + priority prefix + tags verbatim, sorted", () => {
    const result = labelsFor(
      { priority: "urgent", tags: ["mobile", "checkout"] },
      { defaultLabels: ["feedback", "needs-triage"] },
    )
    expect(result).toEqual(["checkout", "feedback", "mobile", "needs-triage", "priority:urgent"])
  })
  test("dedupes when a tag clashes with a default label", () => {
    expect(
      labelsFor({ priority: "normal", tags: ["feedback"] }, { defaultLabels: ["feedback"] }),
    ).toEqual(["feedback", "priority:normal"])
  })
  test("empty tags + empty defaults still includes priority", () => {
    expect(labelsFor({ priority: "low", tags: [] }, { defaultLabels: [] })).toEqual([
      "priority:low",
    ])
  })
})

describe("buildIssueBody", () => {
  const minimal = {
    id: "rid1",
    title: "Checkout crash",
    description: "it crashed on pay",
    pageUrl: "https://app.example.com/checkout",
    reporterEmail: "reporter@example.com",
    createdAt: new Date("2026-04-18T10:42:00Z"),
    screenshotUrl:
      "https://dash.example.com/api/projects/p1/reports/rid1/attachment?kind=screenshot&token=abc&expires=1",
    dashboardUrl: "https://dash.example.com/projects/p1/reports/rid1",
  }

  test("full body contains reporter, page, description, screenshot, footer", () => {
    const body = buildIssueBody(minimal)
    expect(body).toContain("reporter@example.com")
    expect(body).toContain("https://app.example.com/checkout")
    expect(body).toContain("it crashed on pay")
    expect(body).toContain("![Screenshot]")
    expect(body).toContain(minimal.screenshotUrl)
    expect(body).toContain(minimal.dashboardUrl)
  })
  test("no reporter → 'anonymous'", () => {
    const body = buildIssueBody({ ...minimal, reporterEmail: null })
    expect(body).toContain("anonymous")
    expect(body).not.toContain("**anonymous**")
  })
  test("no screenshot → no img tag", () => {
    const body = buildIssueBody({ ...minimal, screenshotUrl: null })
    expect(body).not.toContain("![Screenshot]")
  })
  test("no pageUrl → page line omitted", () => {
    const body = buildIssueBody({ ...minimal, pageUrl: "" })
    expect(body).not.toContain("Page:")
  })
  test("description empty string renders empty description section header", () => {
    const body = buildIssueBody({ ...minimal, description: "" })
    expect(body).toContain("## Description")
  })
})

/**
 * Walk the body the way a markdown renderer does and report whether it ends
 * inside an open code fence, plus the text that sits outside every fence.
 */
function scanFences(body: string): { open: boolean; outside: string } {
  let open: { char: string; len: number } | null = null
  const outside: string[] = []
  for (const line of body.split("\n")) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (m) {
      const run = m[1] ?? ""
      const rest = m[2] ?? ""
      if (open === null) {
        if (!(run.startsWith("`") && rest.includes("`"))) {
          open = { char: run.charAt(0), len: run.length }
          continue
        }
      } else if (run.startsWith(open.char) && run.length >= open.len && rest.trim() === "") {
        open = null
        continue
      }
    }
    if (open === null) outside.push(line)
  }
  return { open: open !== null, outside: outside.join("\n") }
}

/** "@name" sequences GitHub would treat as a mention (not inside an email or a link). */
function liveMentions(text: string): string[] {
  const withoutLinks = text.replace(/https?:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\S*/g, "")
  return withoutLinks.match(/(?<![A-Za-z0-9_])@[A-Za-z0-9][A-Za-z0-9-]*/g) ?? []
}

// Ways of hiding a mention behind something markdown renders away. After
// neutralising, no "@" may sit directly in front of the name any more.
test("mentions hidden behind links, emphasis and character references are defused", () => {
  const hostile = [
    "[x](https://a.co/)@org/team",
    "<https://a.co/>@org/team",
    "_@org/team_",
    "__@org/team__",
    "*@org/team*",
    "&#64;org/team",
    "&#0064;org/team",
    "&#x40;org/team",
    "&#X0040;org/team",
    "&commat;org/team",
    "xhttps://a.co/@org/team",
    "1https://a.co/@org/team",
    "<div>&#64org/team</div>",
    "<div>&#x40org/team</div>",
    "<div>&nbsp@org/team</div>",
    "<div>&#32@org/team</div>",
    `<div>&#${"0".repeat(40)}64org/team</div>`,
    `<div>&#${"0".repeat(40)}32@org/team</div>`,
    "@&#111;rg/team",
    "@&#x6f;rg/team",
  ]
  for (const input of hostile) {
    const out = neutralizeUntrusted(input)
    // No "@" is left touching a name, and no reference that could decode
    // into one survives.
    expect(out).not.toMatch(/@[A-Za-z0-9&]/)
    expect(out).not.toMatch(/&(#[0-9xX]|commat;)/)
  }
  // Ordinary text is left as written.
  expect(neutralizeUntrusted("bob@corp.example")).toBe("bob@corp.example")
  expect(neutralizeUntrusted("https://medium.com/@writer/post")).toBe(
    "https://medium.com/@writer/post",
  )
  expect(neutralizeUntrusted("Tom &amp; Jerry &copy; R&D")).toBe("Tom &amp; Jerry &copy; R&D")
})

// Reports arrive from an anonymous public intake, so everything below treats
// the description, metadata, page URL and logs as hostile input.
describe("buildIssueBody — reporter-controlled text cannot break the issue", () => {
  const RID = "0b6f6a52-2f0e-4c57-9a55-0d6f1c1f7a11"
  const MARKER = `<!-- repro:report:${RID} -->`
  const base = {
    id: RID,
    title: "Checkout crash",
    description: "it crashed on pay",
    pageUrl: "https://app.example.com/checkout",
    reporterEmail: "reporter@example.com",
    createdAt: new Date("2026-04-18T10:42:00Z"),
    screenshotUrl: null,
    dashboardUrl: "https://dash.example.com/projects/p1/reports/rid1",
  }

  test("a console line containing ``` (or a longer run) stays inside its code block", () => {
    const body = buildIssueBody({
      ...base,
      console: [
        { level: "error", ts: 1, args: ["boom ```", "@acme/security # Injected heading"] },
        { level: "log", ts: 2, args: ["`````` six ticks then <!-- comment"] },
      ],
      network: [
        {
          ts: 3,
          method: "GET",
          url: "https://x.example.com/```\n@acme/admins",
          status: 200,
          durationMs: 4,
        },
      ],
    })
    const { open, outside } = scanFences(body)
    expect(open).toBe(false)
    // Nothing the reporter logged leaked out of a fence into live markdown.
    expect(outside).not.toContain("Injected heading")
    expect(outside).not.toContain("six ticks")
    expect(liveMentions(outside)).toEqual([])
    // The <details> wrappers are still balanced and the marker is live.
    expect(outside.match(/<details>/g)?.length).toBe(2)
    expect(outside.match(/<\/details>/g)?.length).toBe(2)
    expect(outside).toContain(MARKER)
  })

  test("an unclosed <!-- in the description cannot hide the rest of the issue", () => {
    const body = buildIssueBody({
      ...base,
      description: "steps:\n<!-- everything after this vanishes",
      metadata: { plan: "pro <!-- and this", note: "<?php hidden" },
      pageUrl: "https://app.example.com/a<!--b",
    })
    // The only HTML comment opener left in the body is our own marker.
    expect(body.match(/<!--/g)?.length).toBe(1)
    expect(body.indexOf("<!--")).toBe(body.indexOf(MARKER))
    expect(body).not.toContain("<?")
    // The reporter's words are still readable.
    expect(body).toContain("everything after this vanishes")
    expect(body.endsWith(MARKER)).toBe(true)
  })

  test("@-mentions from the reporter do not ping anyone; emails and real links survive", () => {
    const body = buildIssueBody({
      ...base,
      reporterEmail: "jane.doe@example.com",
      description:
        "cc @torvalds and @acme/security (@octocat) mail me at bob@corp.example\n" +
        "see https://medium.com/@writer/post and https://@evil/team",
      pageUrl: "https://app.example.com/@profile/settings",
      metadata: { owner: "@acme/admins", "@key": 1 },
      systemInfo: {
        userAgent: "UA @bot-account",
        platform: "@plat",
        language: "en",
        timezone: "UTC",
        timezoneOffset: 0,
        viewport: { w: 1, h: 1 },
        screen: { w: 1, h: 1 },
        dpr: 1,
        online: true,
        referrer: "https://ref.example.com/ @acme/owners",
      },
    })
    expect(liveMentions(body)).toEqual([])
    // Emails are not mangled, and links GitHub autolinks keep working.
    expect(body).toContain("jane.doe@example.com")
    expect(body).toContain("bob@corp.example")
    expect(body).toContain("https://medium.com/@writer/post")
    expect(body).toContain("https://app.example.com/@profile/settings")
    // The names are still readable once the invisible space is removed.
    const visible = body.replaceAll("\u200B", "")
    expect(visible).toContain("cc @torvalds and @acme/security (@octocat)")
    expect(visible).toContain("https://@evil/team")
  })

  test("a code fence the reporter never closed does not swallow the sections below", () => {
    const body = buildIssueBody({
      ...base,
      description: "repro:\n```js\nconsole.log(1)",
      metadata: { plan: "pro" },
      console: [{ level: "log", ts: 1, args: ["hello"] }],
    })
    const { open, outside } = scanFences(body)
    expect(open).toBe(false)
    expect(outside).toContain("## Metadata")
    expect(outside).toContain("<details><summary>Console (1)</summary>")
    expect(outside).toContain(MARKER)
  })

  test("an oversized report is cut between blocks: fences closed, details balanced, marker last", () => {
    // 25 console entries x ~3 KB + 25 network + 300 cookies is far above 60k.
    const consoleEntries = Array.from({ length: 40 }, (_entry, i) => ({
      level: "error" as const,
      ts: i,
      args: Array.from({ length: 10 }, (_arg, j) => `entry-${i}-arg-${j} ${"x".repeat(280)}`),
      stack: "Error: boom\n  at a\n  at b",
    }))
    const network = Array.from({ length: 40 }, (_, i) => ({
      ts: i,
      method: "POST",
      url: `https://api.example.com/v1/items/${i}?q=${"y".repeat(150)}`,
      status: 500,
      durationMs: 12.4,
      error: "z".repeat(120),
    }))
    const cookies = Array.from({ length: 300 }, (_, i) => ({
      name: `cookie_${i}`,
      value: "v".repeat(80),
    }))
    const body = buildIssueBody({
      ...base,
      description: `${"d".repeat(9_000)}\n\`\`\`\nunclosed`,
      console: consoleEntries,
      network,
      cookies,
    })

    expect(body.length).toBeLessThanOrEqual(60_000)
    expect(body.endsWith(MARKER)).toBe(true)
    expect(body).toContain("body truncated")
    expect(body).toContain(base.dashboardUrl)

    const { open, outside } = scanFences(body)
    expect(open).toBe(false)
    const opened = outside.match(/<details>/g)?.length ?? 0
    const closed = outside.match(/<\/details>/g)?.length ?? 0
    expect(opened).toBeGreaterThan(0)
    expect(closed).toBe(opened)
    // The newest console entry is kept, the oldest shown ones are dropped,
    // and the summary says how many are shown.
    expect(body).toContain("entry-39-arg-0")
    expect(body).not.toContain("entry-15-arg-0")
    expect(body).toMatch(/Console \(showing last \d+ of 40\)/)
  })

  test("a huge description is clipped but the footer and marker still survive", () => {
    const body = buildIssueBody({
      ...base,
      description: `intro\n~~~\n${"line of text\n".repeat(8_000)}`,
      metadata: { plan: "pro" },
    })
    expect(body.length).toBeLessThanOrEqual(60_000)
    expect(body.endsWith(MARKER)).toBe(true)
    const { open, outside } = scanFences(body)
    expect(open).toBe(false)
    expect(outside).toContain("## Metadata")
    expect(outside).toContain("body truncated")
  })

  test("a normal report is not marked as truncated", () => {
    const body = buildIssueBody({
      ...base,
      console: [{ level: "log", ts: 1, args: ["hello"] }],
      cookies: [{ name: "a", value: "b" }],
    })
    expect(body).not.toContain("body truncated")
    expect(body).toContain("Console (1)")
    expect(body).toContain("Cookies (1)")
    expect(body.endsWith(MARKER)).toBe(true)
  })
})
