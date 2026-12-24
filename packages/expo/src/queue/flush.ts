import type { QueueItem, QueueStorage } from "./storage"
import type { IntakeClient } from "../intake-client"

export interface QueueStatus {
  pending: number
  lastError: string | null
}

export interface DroppedReport {
  id: string
  status: number
  message: string
}

export interface QueueFlusher {
  flush: () => Promise<void>
  /** Cached snapshot, refreshed at the end of every flush. Sync so the
   *  `useRepro()` hook can read it during render. */
  status: () => QueueStatus
  /** Cancels any scheduled retry and turns `flush` into a no-op. Call on
   *  provider unmount. */
  stop: () => void
  /** Undoes `stop`. An effect's setup must call it, because React StrictMode
   *  runs setup, cleanup, setup on the same flusher instance. */
  start: () => void
}

/** Retries before a report is given up on. Deliberately well above the
 *  backoff ladder's length so the last delay repeats for a while — a report
 *  should survive a multi-minute server outage, not a single bad minute.
 *  Only failures the server answered count; see {@link classifyFailure}. */
const DEFAULT_MAX_ATTEMPTS = 10

/** A broken or hostile Retry-After must not park a report for days. */
const MAX_RETRY_AFTER_MS = 60 * 60 * 1000

export type SubmitFailure =
  /** No retry can fix it: a real 4xx, or a misconfigured intakeUrl. */
  | { kind: "drop"; status: number }
  /** Never reached the server (offline, DNS, timeout). Not the report's fault. */
  | { kind: "network"; status: 0 }
  /** HTTP 429: the server asked for a pause. Not the report's fault either. */
  | { kind: "rate-limited"; status: 429; retryAfterMs: number | null }
  /** A retryable HTTP error. The only kind that counts toward maxAttempts. */
  | { kind: "server"; status: number }

/** Sort a failed submit into the flusher's four outcomes. */
export function classifyFailure(err: unknown): SubmitFailure {
  const e = (typeof err === "object" && err !== null ? err : {}) as {
    status?: unknown
    fatal?: unknown
    retryable?: unknown
    retryAfterMs?: unknown
  }
  const status = typeof e.status === "number" && Number.isFinite(e.status) ? e.status : 0
  // `fatal` marks a client-side defect no retry can fix (misconfigured
  // intakeUrl). It is deliberately separate from "status 0", because a plain
  // network failure while offline also has no status and MUST stay queued.
  if (e.fatal === true) return { kind: "drop", status }
  if (status === 429) {
    const raw = e.retryAfterMs
    const retryAfterMs =
      typeof raw === "number" && Number.isFinite(raw) && raw >= 0
        ? Math.min(raw, MAX_RETRY_AFTER_MS)
        : null
    return { kind: "rate-limited", status: 429, retryAfterMs }
  }
  if (status < 400) return { kind: "network", status: 0 }
  const retryable = typeof e.retryable === "boolean" ? e.retryable : status >= 500
  return retryable ? { kind: "server", status } : { kind: "drop", status }
}

export function createQueueFlusher(opts: {
  queue: QueueStorage
  client: IntakeClient
  backoffMs: number[]
  maxAttempts?: number
  /** Called when a report is discarded — either a non-retryable client error
   *  or a retryable one that exhausted `maxAttempts`. Without this a failure
   *  deleted the user's report with no trace anywhere, which is exactly how a
   *  400 on the logs part went unnoticed in production. */
  onDrop?: (info: DroppedReport) => void
}): QueueFlusher {
  const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  const ladder = opts.backoffMs.length > 0 ? opts.backoffMs : [30_000]
  let running = false
  // Set when flush() is called while a pass is in flight: the user submitted a
  // report mid-upload. Without it that report waited for an unrelated trigger.
  let rerunRequested = false
  // Whether that mid-flight call came from outside rather than the retry timer.
  let rerunExternal = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let snapshot: QueueStatus = { pending: 0, lastError: null }

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  /** Schedule the next sweep for the soonest-due pending item. One timer for
   *  the whole queue — per-item timers would stampede the server on wake. */
  function scheduleRetry(dueTimes: number[]) {
    if (stopped || dueTimes.length === 0) return
    const delay = Math.max(0, Math.min(...dueTimes) - Date.now())
    clearTimer()
    timer = setTimeout(() => {
      timer = null
      void run(false)
    }, delay)
    // Never hold the RN event loop open on this timer's account.
    ;(timer as unknown as { unref?: () => void }).unref?.()
  }

  interface PassResult {
    lastError: string | null
    /** Earliest next-send time of every item that failed and is still queued. */
    dueTimes: number[]
  }

  function backoffFor(step: number): number {
    return ladder[Math.min(step, ladder.length - 1)] ?? ladder.at(-1) ?? 0
  }

  // No wait the flusher hands out is longer than this. Used to cap a stored
  // `notBefore`, so a device clock that was moved backwards cannot leave a
  // report waiting for a time that is now days away.
  const longestWait = Math.max(MAX_RETRY_AFTER_MS, ...ladder)

  /** When a failed item may be sent again; null if it never failed. */
  function dueAt(item: QueueItem, now: number): number | null {
    if (item.notBefore) {
      const t = Date.parse(item.notBefore)
      if (!Number.isNaN(t)) return Math.min(t, now + longestWait)
    }
    // Items written before `notBefore` existed.
    if (item.lastErrorAt === null) return null
    const failedAt = Date.parse(item.lastErrorAt)
    if (Number.isNaN(failedAt)) return null
    return failedAt + backoffFor(item.attempts)
  }

  /**
   * One sweep over everything currently queued. An item that failed recently
   * is left alone until its backoff has elapsed, so a trigger (foreground,
   * connectivity, a new report) cannot re-send it early and burn an attempt.
   *
   * `retryOfflineNow` is the one exception, used by outside triggers: an item
   * whose last failure never reached the server is sent regardless. That is
   * what makes "back online" deliver straight away, and it costs nothing —
   * those failures do not count toward maxAttempts.
   */
  async function flushOnce(retryOfflineNow: boolean): Promise<PassResult> {
    let lastError: string | null = null
    const dueTimes: number[] = []
    const items = await opts.queue.all()
    const now = Date.now()
    // eslint-disable-next-line no-await-in-loop
    for (const item of items) {
      const due = dueAt(item, now)
      const skipWait = retryOfflineNow && item.lastFailure === "network"
      if (due !== null && due > now && !skipWait) {
        // Still pending, still owed a retry: keep it in the timer's input and
        // keep its error visible in the status snapshot.
        dueTimes.push(due)
        lastError ??= item.lastError
        continue
      }
      try {
        // eslint-disable-next-line no-await-in-loop
        await opts.client.submit({
          idempotencyKey: item.id,
          input: item.payload.input,
          attachments: item.payload.attachments.map((a) => ({
            ...a,
            contentType:
              a.contentType ??
              (a.kind === "annotated-screenshot" || a.kind === "screenshot"
                ? "image/png"
                : "application/octet-stream"),
          })),
          logs: item.payload.logs,
        })
        // eslint-disable-next-line no-await-in-loop
        await opts.queue.remove(item.id)
      } catch (err) {
        const failure = classifyFailure(err)
        const message = err instanceof Error ? err.message : String(err)

        if (failure.kind === "drop") {
          // eslint-disable-next-line no-await-in-loop
          await opts.queue.remove(item.id)
          lastError = `report dropped (HTTP ${failure.status}): ${message}`
          opts.onDrop?.({ id: item.id, status: failure.status, message })
          continue
        }

        // Being offline or rate limited says nothing about the report, so
        // neither uses up an attempt: a phone left offline overnight must
        // still deliver in the morning. They only grow the backoff.
        const counts = failure.kind === "server"
        const attempts = counts ? item.attempts + 1 : item.attempts
        if (counts && attempts >= maxAttempts) {
          // eslint-disable-next-line no-await-in-loop
          await opts.queue.remove(item.id)
          lastError = `report dropped after ${attempts} attempts: ${message}`
          opts.onDrop?.({ id: item.id, status: failure.status, message })
          continue
        }

        const transientFailures = counts ? 0 : (item.transientFailures ?? 0) + 1
        const failedAt = Date.now()
        const wait =
          failure.kind === "rate-limited" && failure.retryAfterMs !== null
            ? failure.retryAfterMs
            : backoffFor(counts ? attempts : transientFailures)
        lastError = message
        dueTimes.push(failedAt + wait)
        // eslint-disable-next-line no-await-in-loop
        await opts.queue.update(item.id, {
          attempts,
          lastError,
          lastErrorAt: new Date(failedAt).toISOString(),
          lastFailure: failure.kind,
          transientFailures,
          notBefore: new Date(failedAt + wait).toISOString(),
        })
      }
    }
    return { lastError, dueTimes }
  }

  /** `external` is true for calls from outside (app foregrounded, back
   *  online, report submitted) and false for the flusher's own retry timer. */
  async function run(external: boolean) {
    if (stopped) return
    if (running) {
      rerunRequested = true
      rerunExternal ||= external
      return
    }
    running = true
    clearTimer()
    let result: PassResult = { lastError: null, dueTimes: [] }
    try {
      let retryOfflineNow = external
      do {
        rerunRequested = false
        rerunExternal = false
        // eslint-disable-next-line no-await-in-loop -- passes are sequential by definition
        result = await flushOnce(retryOfflineNow)
        if (stopped) break
        // A rerun asked for from outside (typically "back online" landing
        // while a pass was still timing out) gets the same treatment as any
        // other outside trigger.
        retryOfflineNow = rerunExternal
      } while (rerunRequested)
    } finally {
      // Always release the lock, even when a pass throws (storage failure):
      // a stuck `running` would silently park every later report.
      running = false
      // Recount from storage rather than tracking deltas — the queue evicts
      // on enqueue, so a derived counter would drift.
      const remaining = await opts.queue.all().catch(() => null)
      snapshot = {
        pending: remaining?.length ?? snapshot.pending,
        lastError: result.lastError,
      }
      scheduleRetry(result.dueTimes)
    }
  }

  return {
    flush: () => run(true),
    status: () => snapshot,
    stop: () => {
      stopped = true
      clearTimer()
    },
    start: () => {
      stopped = false
    },
  }
}
