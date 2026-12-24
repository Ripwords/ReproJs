const BACKOFF_MS = [10_000, 30_000, 120_000, 600_000, 3_600_000] as const

/**
 * TTL for the signed screenshot URL embedded in a GitHub issue body.
 *
 * GitHub issues are permanent and GitHub proxies embedded images through its
 * Camo cache, which re-fetches the source long after the issue was created
 * (cache eviction, first view of an old issue, etc.). A short TTL therefore
 * meant every issue older than the TTL rendered a broken image the moment Camo
 * re-requested it — a previous 7-day value made this surface ~1 week after each
 * report. The token is HMAC-scoped to a single (project, report, screenshot),
 * so an effectively-permanent expiry is the correct lifetime for an embed in a
 * permanent document. 100 years ≈ permanent for any realistic deployment.
 */
export const GITHUB_EMBED_SCREENSHOT_TTL_SECONDS = 100 * 365 * 24 * 60 * 60

// Raster formats GitHub renders inline. SVG is left out on purpose: it can
// carry script, and GitHub's proxy refuses it anyway.
const EMBEDDABLE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])

/** Most images embedded in one issue body; the rest are counted in a note. */
export const MAX_EMBEDDED_IMAGES = 10

// GitHub's image proxy gives up on files above roughly 5 MB, which would show
// as a broken picture. Bigger images are written as a plain link instead.
const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024

/**
 * True when an attachment row is a picture that may be served through a
 * signed link and embedded in a GitHub issue. Screenshots are always PNG;
 * gallery media and uploaded files count only with a raster image type.
 */
export function isEmbeddableImage(row: { kind: string; contentType: string }): boolean {
  if (row.kind === "screenshot" || row.kind === "annotated-screenshot") return true
  if (row.kind !== "media" && row.kind !== "user-file") return false
  const type = row.contentType.split(";")[0]?.trim().toLowerCase() ?? ""
  return EMBEDDABLE_IMAGE_TYPES.has(type)
}

export interface IssueImage {
  url: string
  /** Shown as alt text and as the link label; untrusted (reporter-supplied). */
  label: string
  sizeBytes: number
}

export function computeBackoff(attempts: number): number {
  const idx = Math.max(0, Math.min(attempts - 1, BACKOFF_MS.length - 1))
  return BACKOFF_MS[idx] ?? BACKOFF_MS[0]
}

export interface LabelsForReport {
  priority: "low" | "normal" | "high" | "urgent"
  tags: readonly string[]
}

export interface LabelsForIntegration {
  defaultLabels: readonly string[]
}

export function labelsFor(report: LabelsForReport, integration: LabelsForIntegration): string[] {
  const seen = new Set<string>()
  const add = (s: string) => {
    if (!seen.has(s)) seen.add(s)
  }
  for (const l of integration.defaultLabels) add(l)
  add(`priority:${report.priority}`)
  for (const t of report.tags) add(t)
  return [...seen].toSorted()
}

export interface ParsedLabelSync {
  /** null = no priority:* label present; caller should leave priority unchanged */
  priority: LabelsForReport["priority"] | null
  tags: string[]
}

/**
 * Converts the full GitHub label set on an issue back to dashboard-native fields.
 * defaultLabels are skipped (they are project-level metadata, not report tags).
 * priority:* labels are extracted into the priority field.
 */
export function parseGithubLabels(
  issueLabels: string[],
  defaultLabels: readonly string[],
): ParsedLabelSync {
  const defaultSet = new Set(defaultLabels)
  let priority: LabelsForReport["priority"] | null = null
  const tags: string[] = []

  for (const label of issueLabels) {
    if (defaultSet.has(label)) continue
    const m = label.match(/^priority:(low|normal|high|urgent)$/)
    if (m) {
      priority = m[1] as LabelsForReport["priority"]
      continue
    }
    tags.push(label)
  }

  return { priority, tags }
}

export interface SystemInfoShape {
  userAgent: string
  platform: string
  language: string
  timezone: string
  timezoneOffset: number
  viewport: { w: number; h: number }
  screen: { w: number; h: number }
  dpr: number
  online: boolean
  connection?: { effectiveType?: string; rtt?: number; downlink?: number }
  referrer?: string
}

export interface ConsoleEntryShape {
  level: "log" | "info" | "warn" | "error" | "debug"
  ts: number
  args: readonly string[]
  stack?: string
}

export interface NetworkEntryShape {
  ts: number
  method: string
  url: string
  status: number | null
  durationMs: number | null
  error?: string
}

export interface BreadcrumbShape {
  ts: number
  event: string
  level: "debug" | "info" | "warn" | "error"
  data?: Record<string, string | number | boolean | null>
}

export interface CookieShape {
  name: string
  value: string
}

export interface BuildIssueBodyInput {
  id: string
  title: string
  description: string
  pageUrl: string
  reporterEmail: string | null
  createdAt: Date
  screenshotUrl: string | null
  /** Extra pictures (gallery media, uploaded images), in display order. */
  images?: readonly IssueImage[]
  /** Attachments that cannot be shown in the issue: videos, other files, images over the cap. */
  otherAttachmentCount?: number
  dashboardUrl: string
  systemInfo?: SystemInfoShape
  metadata?: Record<string, string | number | boolean>
  console?: readonly ConsoleEntryShape[]
  network?: readonly NetworkEntryShape[]
  breadcrumbs?: readonly BreadcrumbShape[]
  cookies?: readonly CookieShape[]
}

const MAX_BODY = 60_000
const MAX_LOG_ENTRIES = 25
const MAX_LINE = 500

export function reportMarker(reportId: string): string {
  return `repro:report:${reportId}`
}

function fmtUtc(d: Date): string {
  const iso = d.toISOString()
  return `${iso.slice(0, 16).replace("T", " ")} UTC`
}

function fmtTs(ts: number): string {
  const d = new Date(ts)
  return `${d.toISOString().slice(11, 23)}Z`
}

function clip(s: string, n: number = MAX_LINE): string {
  if (s.length <= n) return s
  return `${s.slice(0, n)}… (+${s.length - n}ch)`
}

// Longest run of backticks anywhere in `content`.
function longestBacktickRun(content: string): number {
  let longest = 0
  for (const run of content.match(/`+/g) ?? []) longest = Math.max(longest, run.length)
  return longest
}

// The fence must be longer than any backtick run inside it, otherwise a log
// line containing ``` would close the block early and the rest of the line
// would render as live markdown.
function fence(content: string, lang = ""): string {
  const ticks = "`".repeat(Math.max(3, longestBacktickRun(content) + 1))
  return `${ticks}${lang}\n${content}\n${ticks}`
}

function details(summary: string, body: string): string {
  return `<details><summary>${summary}</summary>\n\n${body}\n\n</details>`
}

const ZWSP = "\u200B"

// A bare URL GitHub will autolink as a whole (real dotted host). An "@" inside
// such a link is part of the link, not a mention, so it is left untouched.
// The match stops at anything that can end a link in markdown (")", "]", ">",
// quotes, emphasis marks, "|"), otherwise `[x](https://a.co/)@org/team` would
// carry a live mention out inside the "url". It also has to start where
// GitHub would start a link (line start, space, emphasis mark or "("), so
// `xhttps://a.co/@org` is not mistaken for one. An "@" straight after a
// ";"-less character reference (`&nbsp@org`) is defused as well.
const URL_OR_MENTION =
  /(?<![^\s*_~(])https?:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?::\d+)?(?:[/?#][^\s<>()[\]*_~`"'|]*)?|(?:(?<![A-Za-z0-9])|(?<=&[A-Za-z][A-Za-z0-9]{1,31})|(?<=#[xX]?[0-9a-fA-F]+))@/g

// Numeric character references (`&#64;`, `&#x40`, `&#111;` …) can spell an
// "@" or the name after it, with or without the ";" and with any number of
// leading zeros. Rather than chase each spelling, every one is shown as typed.
const AT_ENTITY = /&(?=#[0-9xX]|commat;)/g

/**
 * Make reporter-supplied text safe to place in an issue or comment body.
 * Reports come from an anonymous public intake, so the text must not be able
 * to (a) ping people or teams with @-mentions, or (b) open an HTML comment /
 * declaration (`<!--`, `<!x`, `<?`) that hides everything after it. Both are
 * broken with an invisible zero-width space, so the text reads the same.
 * Email addresses are untouched ("@" after a word character is not a mention).
 */
export function neutralizeUntrusted(text: string): string {
  return text
    .replace(/<(?=[!?])/g, `<${ZWSP}`)
    .replace(AT_ENTITY, "&amp;")
    .replace(URL_OR_MENTION, (m) => (m === "@" ? `@${ZWSP}` : m))
}

/**
 * If `text` ends inside an open fenced code block (reporter wrote one and
 * never closed it, or clipping cut it in half), close it so whatever is
 * appended next renders normally.
 */
function closeOpenFence(text: string): string {
  let open: { char: string; len: number } | null = null
  for (const line of text.split("\n")) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!m) continue
    const run = m[1] ?? ""
    const rest = m[2] ?? ""
    const char = run.charAt(0)
    if (open === null) {
      // A backtick fence's info string may not contain backticks.
      if (char === "`" && rest.includes("`")) continue
      open = { char, len: run.length }
    } else if (char === open.char && run.length >= open.len && rest.trim() === "") {
      open = null
    }
  }
  return open === null ? text : `${text}\n${open.char.repeat(open.len)}`
}

function renderEnvironment(s: SystemInfoShape): string {
  const safe = neutralizeUntrusted
  const lines: string[] = []
  lines.push(`- **User agent:** ${safe(clip(s.userAgent, 200))}`)
  lines.push(`- **Platform:** ${safe(s.platform)}`)
  lines.push(
    `- **Viewport:** ${s.viewport.w}×${s.viewport.h}  **Screen:** ${s.screen.w}×${s.screen.h}  **DPR:** ${s.dpr}`,
  )
  const tz = s.timezoneOffset >= 0 ? `+${s.timezoneOffset / 60}` : `${s.timezoneOffset / 60}`
  lines.push(`- **Language:** ${safe(s.language)}  **Timezone:** ${safe(s.timezone)} (UTC${tz})`)
  const net: string[] = [`online=${s.online}`]
  if (s.connection?.effectiveType) net.push(`type=${safe(s.connection.effectiveType)}`)
  if (s.connection?.rtt != null) net.push(`rtt=${s.connection.rtt}ms`)
  if (s.connection?.downlink != null) net.push(`down=${s.connection.downlink}Mbps`)
  lines.push(`- **Connection:** ${net.join(", ")}`)
  if (s.referrer) lines.push(`- **Referrer:** ${safe(clip(s.referrer, 200))}`)
  return lines.join("\n")
}

function renderMetadata(m: Record<string, string | number | boolean>): string {
  return Object.entries(m)
    .map(([k, v]) => `- **${neutralizeUntrusted(k)}:** ${neutralizeUntrusted(String(v))}`)
    .join("\n")
}

// One collapsible diagnostics block before it is rendered: a summary line and
// the log entries that go inside its code fence. Kept apart so the body
// builder can drop entries to fit the size limit without ever cutting through
// a fence or a <details> tag.
interface LogSection {
  name: string
  /** Entries in the source list (before the "last N" cut). */
  total: number
  entries: string[]
}

function logSection(name: string, total: number, entries: string[]): LogSection {
  return { name, total, entries }
}

function consoleSection(entries: readonly ConsoleEntryShape[]): LogSection {
  const lines = entries.slice(-MAX_LOG_ENTRIES).map((e) => {
    const args = e.args.map((a) => clip(a, 300)).join(" ")
    const stack = e.stack ? `\n    ${clip(e.stack.split("\n").slice(0, 4).join(" | "), 400)}` : ""
    return `[${fmtTs(e.ts)}] ${e.level.toUpperCase().padEnd(5)} ${args}${stack}`
  })
  return logSection("Console", entries.length, lines)
}

function networkSection(entries: readonly NetworkEntryShape[]): LogSection {
  const lines = entries.slice(-MAX_LOG_ENTRIES).map((e) => {
    const status = e.status == null ? "---" : String(e.status)
    const dur = e.durationMs == null ? "—" : `${Math.round(e.durationMs)}ms`
    const err = e.error ? `  ERROR: ${clip(e.error, 150)}` : ""
    return `[${fmtTs(e.ts)}] ${e.method.padEnd(6)} ${status.padEnd(4)} ${dur.padEnd(8)} ${clip(e.url, 200)}${err}`
  })
  return logSection("Network", entries.length, lines)
}

function breadcrumbsSection(entries: readonly BreadcrumbShape[]): LogSection {
  const lines = entries.slice(-MAX_LOG_ENTRIES).map((e) => {
    const data = e.data ? ` ${JSON.stringify(e.data)}` : ""
    return `[${fmtTs(e.ts)}] ${e.level.toUpperCase().padEnd(5)} ${e.event}${clip(data, 200)}`
  })
  return logSection("Breadcrumbs", entries.length, lines)
}

function cookiesSection(entries: readonly CookieShape[]): LogSection {
  const lines = entries.map((c) => `${c.name}=${clip(c.value, 80)}`)
  return logSection("Cookies", entries.length, lines)
}

function renderLogSection(section: LogSection, shown: readonly string[]): string {
  const header =
    shown.length < section.total
      ? `${section.name} (showing last ${shown.length} of ${section.total})`
      : `${section.name} (${section.total})`
  return details(header, fence(shown.join("\n")))
}

/**
 * Render a section in at most `budget` characters, keeping the newest entries
 * and dropping the oldest. Returns null when not even one entry fits; `cut`
 * says entries were dropped to fit.
 */
function fitLogSection(section: LogSection, budget: number): { text: string; cut: boolean } | null {
  const full = renderLogSection(section, section.entries)
  if (full.length <= budget) return { text: full, cut: false }
  // Size of everything except the entries: worst-case header, plus the fence
  // width the full entry list needs, plus a little slack for the counter.
  const overhead = renderLogSection({ ...section, total: section.total + 1 }, []).length + 8
  const fenceExtra = 2 * (Math.max(3, longestBacktickRun(section.entries.join("\n")) + 1) - 3)
  let used = overhead + fenceExtra
  let keepFrom = section.entries.length
  while (keepFrom > 0) {
    const next = (section.entries[keepFrom - 1] ?? "").length + 1
    if (used + next > budget) break
    used += next
    keepFrom -= 1
  }
  if (keepFrom === section.entries.length) return null
  return { text: renderLogSection(section, section.entries.slice(keepFrom)), cut: true }
}

// Reporter-supplied file names end up inside `![...]` / `[...]`. Keep only
// characters that cannot close the bracket or start other markdown/HTML.
function safeImageLabel(label: string): string {
  const cleaned = label.replace(/[^\p{L}\p{N} ._-]/gu, "").trim()
  return cleaned.length > 0 ? cleaned.slice(0, 80) : "Attachment"
}

function renderImage(image: IssueImage): string {
  const label = safeImageLabel(image.label)
  return image.sizeBytes > MAX_INLINE_IMAGE_BYTES
    ? `[${label}](${image.url})`
    : `![${label}](${image.url})`
}

const TRUNCATION_NOTE = "_(…body truncated — open in dashboard for full detail)_"

export function buildIssueBody(input: BuildIssueBodyInput): string {
  // The footer (dashboard link + hidden idempotency marker) is built first
  // and its size reserved, so no amount of reporter content can push the
  // marker out. Reconcile uses the marker to detect half-created issues on
  // retry without producing duplicates.
  const footer = [
    "",
    "---",
    "",
    `<sub>Replay, attachments and full history: ${input.dashboardUrl}</sub>`,
    "",
    `<!-- ${reportMarker(input.id)} -->`,
  ].join("\n")
  // Room for everything above the footer, with the truncation note reserved.
  const budget = MAX_BODY - footer.length - TRUNCATION_NOTE.length - 4
  let truncated = false

  const before: string[] = []
  const reporter = input.reporterEmail
    ? `**${neutralizeUntrusted(input.reporterEmail)}**`
    : "anonymous"
  before.push(`> Reported by ${reporter} via Repro`)
  if (input.pageUrl) before.push(`> Page: ${neutralizeUntrusted(input.pageUrl)}`)
  before.push(`> Captured: ${fmtUtc(input.createdAt)}`)
  before.push("")
  before.push("## Description")
  before.push("")

  const after: string[] = []
  if (input.screenshotUrl) {
    after.push("")
    after.push(`![Screenshot](${input.screenshotUrl})`)
  }
  for (const image of input.images ?? []) {
    after.push("")
    after.push(renderImage(image))
  }
  if (input.otherAttachmentCount && input.otherAttachmentCount > 0) {
    const n = input.otherAttachmentCount
    after.push("")
    after.push(
      `_${n} more attachment${n === 1 ? "" : "s"} not shown here — [open in the dashboard](${input.dashboardUrl})_`,
    )
  }

  if (input.systemInfo) {
    after.push("")
    after.push("## Environment")
    after.push("")
    after.push(renderEnvironment(input.systemInfo))
  }

  if (input.metadata && Object.keys(input.metadata).length > 0) {
    after.push("")
    after.push("## Metadata")
    after.push("")
    after.push(renderMetadata(input.metadata))
  }

  // The description is the only free-form markdown block: clip it (never the
  // assembled body) when the fixed parts leave too little room, then close a
  // code fence the reporter — or the clip — left open so it cannot swallow
  // the sections below.
  const beforeText = before.join("\n")
  const afterText = after.length > 0 ? `\n${after.join("\n")}` : ""
  let description = neutralizeUntrusted(input.description) || "_(no description)_"
  const descriptionRoom = Math.max(0, budget - beforeText.length - 1 - afterText.length - 8)
  if (description.length > descriptionRoom) {
    description = description.slice(0, descriptionRoom)
    truncated = true
  }
  description = closeOpenFence(description)

  let head = `${beforeText}\n${description}${afterText}`
  if (head.length > budget) {
    // Environment / metadata alone are over the limit. They are plain list
    // lines (no fences, no open tags), so cutting at a line end is safe.
    const cut = head.lastIndexOf("\n", budget)
    head = head.slice(0, cut > 0 ? cut : budget)
    truncated = true
  }

  const sections: LogSection[] = []
  if (input.console && input.console.length > 0) sections.push(consoleSection(input.console))
  if (input.network && input.network.length > 0) sections.push(networkSection(input.network))
  if (input.breadcrumbs && input.breadcrumbs.length > 0)
    sections.push(breadcrumbsSection(input.breadcrumbs))
  if (input.cookies && input.cookies.length > 0) sections.push(cookiesSection(input.cookies))

  const DIAGNOSTICS_HEADING = "\n\n## Diagnostics\n"
  let remaining = budget - head.length - DIAGNOSTICS_HEADING.length
  const rendered: string[] = []
  for (const section of sections) {
    // Each block is closed on its own, so a block that does not fit is
    // shortened from its oldest entries or left out — never cut mid-fence.
    const fitted = fitLogSection(section, remaining - 2)
    if (fitted === null) {
      truncated = true
      continue
    }
    if (fitted.cut) truncated = true
    rendered.push(fitted.text)
    remaining -= fitted.text.length + 2
  }

  let body = head
  if (rendered.length > 0) body += `${DIAGNOSTICS_HEADING}\n${rendered.join("\n\n")}`
  if (truncated) body += `\n\n${TRUNCATION_NOTE}`
  return `${body}\n${footer}`
}
