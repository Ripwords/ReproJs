/** Must stay >= the dashboard's INTAKE_MIN_DWELL_MS default (1500). */
export const MIN_DWELL_MS = 1500

/** Upper bound of `_dwellMs` in the intake schema (packages/shared/src/reports.ts). */
export const MAX_DWELL_MS = 86_400_000

/**
 * Time the wizard was open, kept inside what the intake API accepts.
 *
 * The floor covers clock skew and a missing open time; the server's
 * anti-abuse gate refuses anything shorter. The ceiling covers a wizard left
 * open for more than a day: the schema rejects a larger number with a 400,
 * and a 400 makes the queue discard the report.
 */
export function dwellMs(openedAt: number | null, now: number): number {
  if (openedAt === null) return MIN_DWELL_MS
  const elapsed = Math.round(now - openedAt)
  if (!Number.isFinite(elapsed)) return MIN_DWELL_MS
  return Math.min(MAX_DWELL_MS, Math.max(MIN_DWELL_MS, elapsed))
}
