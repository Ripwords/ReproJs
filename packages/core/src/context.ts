import type { CookieEntry, ReportContext, ReporterIdentity, SystemInfo } from "@reprojs/shared"

export function gatherContext(
  reporter: ReporterIdentity | null,
  metadata: Record<string, string | number | boolean> | undefined,
  extras?: { systemInfo?: SystemInfo; cookies?: CookieEntry[] },
): ReportContext {
  return {
    // The intake schema caps these (2048 / 1000 chars); sending more would get
    // the whole report rejected with a 400.
    pageUrl: location.href.slice(0, 2048),
    userAgent: navigator.userAgent.slice(0, 1000),
    viewport: { w: window.innerWidth, h: window.innerHeight },
    timestamp: new Date().toISOString(),
    ...(reporter ? { reporter } : {}),
    ...(metadata ? { metadata } : {}),
    ...(extras?.systemInfo ? { systemInfo: extras.systemInfo } : {}),
    ...(extras?.cookies ? { cookies: extras.cookies } : {}),
  }
}

// Same shape the server accepts (zod's `z.email()`), so an address that
// passes here cannot be the reason a report is rejected.
const EMAIL_RE =
  /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/

/**
 * Makes a host-supplied identity safe to attach to every report. The intake
 * API validates `reporter` strictly, so one bad field (`email: ""` from a
 * logged-out user is the common case) would make every report fail with 400.
 * Drop the bad email and keep the rest.
 */
export function sanitizeReporter(reporter: ReporterIdentity | null): ReporterIdentity | null {
  if (!reporter) return reporter
  const out = { ...reporter }
  if (out.email !== undefined && !(typeof out.email === "string" && EMAIL_RE.test(out.email))) {
    if (out.email) console.warn("[repro] identify: ignoring an invalid email address")
    delete out.email
  }
  if (typeof out.name === "string") out.name = out.name.slice(0, 200)
  return out
}
