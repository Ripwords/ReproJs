import { test, expect, mock } from "bun:test"

const memory = new Map<string, string>()
mock.module("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => memory.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      memory.set(k, v)
    },
    removeItem: async (k: string) => {
      memory.delete(k)
    },
  },
}))

const { createQueueFlusher } = await import("./flush")
const { createQueueStorage } = await import("./storage")
type IntakeClient = import("../intake-client").IntakeClient

function fakeItem(id: string) {
  return {
    id,
    createdAt: new Date().toISOString(),
    payload: { input: { title: id } as never, attachments: [] },
    attempts: 0,
    lastErrorAt: null,
    lastError: null,
  }
}

test("flush submits all items and removes on success", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("a"))
  await q.enqueue(fakeItem("b"))
  const submitted: string[] = []
  const client: IntakeClient = {
    submit: async ({ idempotencyKey }) => {
      submitted.push(idempotencyKey)
      return { id: "server-" + idempotencyKey }
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [1, 2, 4, 8] })
  await flusher.flush()
  // oxlint-disable-next-line unicorn/no-array-sort
  expect([...submitted].sort()).toEqual(["a", "b"])
  expect(await q.all()).toEqual([])
})

test("flush increments attempts on retryable error and keeps the item", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("x"))
  const client: IntakeClient = {
    submit: async () => {
      const err = new Error("500") as Error & { status?: number; retryable?: boolean }
      err.status = 503
      err.retryable = true
      throw err
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [1, 2, 4, 8] })
  await flusher.flush()
  // Stop the retry timer: the queue file is shared by every test here, so a
  // flusher left running keeps failing (and finally dropping) later tests' items.
  flusher.stop()
  const items = await q.all()
  expect(items).toHaveLength(1)
  expect(items[0]?.attempts).toBe(1)
  expect(items[0]?.lastError).toContain("500")
})

test("flush drops the item on non-retryable 4xx", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("x"))
  const client: IntakeClient = {
    submit: async () => {
      const err = new Error("400") as Error & { status?: number; retryable?: boolean }
      err.status = 400
      err.retryable = false
      throw err
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [1, 2, 4, 8] })
  await flusher.flush()
  expect(await q.all()).toEqual([])
})

// `useRepro().queue.pending` / `.lastError` are public API. They were wired to
// a hardcoded `{ pending: 0, lastError: null }` stub in the provider, so a host
// app could never see that reports were failing. The flusher owns the real
// numbers.
test("status reports the pending count and the last error", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("x"))
  const client: IntakeClient = {
    submit: async () => {
      const err = new Error("Invalid logs payload") as Error & {
        status?: number
        retryable?: boolean
      }
      err.status = 503
      err.retryable = true
      throw err
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [1, 2, 4, 8] })
  await flusher.flush()
  flusher.stop()
  const status = flusher.status()
  expect(status.pending).toBe(1)
  expect(status.lastError).toContain("Invalid logs payload")
})

test("status clears lastError once the queue drains", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("ok"))
  const client: IntakeClient = { submit: async () => ({ id: "server" }) }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [1, 2, 4, 8] })
  await flusher.flush()
  const status = flusher.status()
  expect(status.pending).toBe(0)
  expect(status.lastError).toBeNull()
})

// A dropped report must not vanish without a trace.
test("onDrop fires when a report is discarded as non-retryable", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("doomed"))
  const dropped: Array<{ id: string; status: number; message: string }> = []
  const client: IntakeClient = {
    submit: async () => {
      const err = new Error("Invalid logs payload") as Error & {
        status?: number
        retryable?: boolean
      }
      err.status = 400
      err.retryable = false
      throw err
    },
  }
  const flusher = createQueueFlusher({
    queue: q,
    client,
    backoffMs: [1, 2, 4, 8],
    onDrop: (info) => dropped.push(info),
  })
  await flusher.flush()
  expect(await q.all()).toEqual([])
  expect(dropped).toHaveLength(1)
  expect(dropped[0]?.id).toBe("doomed")
  expect(dropped[0]?.status).toBe(400)
})

// `backoffMs` was accepted and then never read — there was no retry timer at
// all. A retryable failure (5xx / 429 / offline) parked the report until the
// app was cold-started or backgrounded and re-foregrounded.
test("retries automatically on a backoff timer without an external trigger", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("retry-me"))
  let calls = 0
  const client: IntakeClient = {
    submit: async () => {
      calls += 1
      if (calls === 1) {
        const err = new Error("503") as Error & { status?: number; retryable?: boolean }
        err.status = 503
        err.retryable = true
        throw err
      }
      return { id: "server" }
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [5, 10] })
  await flusher.flush()
  expect(await q.all()).toHaveLength(1)
  // No manual flush, no AppState change, no connectivity flip.
  await new Promise((r) => setTimeout(r, 80))
  expect(calls).toBe(2)
  expect(await q.all()).toEqual([])
  flusher.stop()
})

// `attempts` was incremented but never consulted, so a permanently-failing
// item retried forever.
test("drops the item once maxAttempts is exhausted and reports it", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("doomed"))
  const dropped: Array<{ id: string; status: number }> = []
  const client: IntakeClient = {
    submit: async () => {
      const err = new Error("503") as Error & { status?: number; retryable?: boolean }
      err.status = 503
      err.retryable = true
      throw err
    },
  }
  const flusher = createQueueFlusher({
    queue: q,
    client,
    backoffMs: [1],
    maxAttempts: 2,
    onDrop: (info) => dropped.push(info),
  })
  await flusher.flush()
  await new Promise((r) => setTimeout(r, 60))
  expect(await q.all()).toEqual([])
  expect(dropped).toHaveLength(1)
  expect(dropped[0]?.id).toBe("doomed")
  flusher.stop()
})

test("stop() cancels a pending retry timer", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("x"))
  let calls = 0
  const client: IntakeClient = {
    submit: async () => {
      calls += 1
      const err = new Error("503") as Error & { status?: number; retryable?: boolean }
      err.status = 503
      err.retryable = true
      throw err
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [5] })
  await flusher.flush()
  expect(calls).toBe(1)
  flusher.stop()
  await new Promise((r) => setTimeout(r, 60))
  expect(calls).toBe(1)
})

test("a fatal client error is dropped immediately, not retried", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("fatal"))
  const dropped: Array<{ status: number }> = []
  const client: IntakeClient = {
    submit: async () => {
      throw Object.assign(new Error("intakeUrl did not return JSON"), {
        status: 0,
        retryable: false,
        fatal: true,
      })
    },
  }
  const flusher = createQueueFlusher({
    queue: q,
    client,
    backoffMs: [1, 2],
    maxAttempts: 10,
    onDrop: (info) => dropped.push({ status: info.status }),
  })
  await flusher.flush()
  expect(dropped).toHaveLength(1)
  expect(await q.all()).toEqual([])
  flusher.stop()
})

// Guards the offline queue: a network failure while offline throws with no
// status and no `fatal` flag. It must be retried, never discarded — otherwise
// the fatal-error fix would silently break offline reporting.
test("a plain network failure (offline) stays retryable", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("offline"))
  const dropped: unknown[] = []
  const client: IntakeClient = {
    submit: async () => {
      throw new TypeError("Network request failed")
    },
  }
  const flusher = createQueueFlusher({
    queue: q,
    client,
    backoffMs: [1, 2],
    maxAttempts: 10,
    onDrop: (info) => dropped.push(info),
  })
  await flusher.flush()
  expect(dropped).toHaveLength(0)
  expect(await q.all()).toHaveLength(1)
  flusher.stop()
})

// `flush()` returned early while another flush was running, so a report
// enqueued during that window was not sent until an unrelated trigger: the
// next foreground, a connectivity flip, or a retry timer that only exists when
// something had failed. On a healthy connection that could be "never".
test("a flush requested mid-flush runs one more pass when the current one ends", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("slow"))
  let release: (() => void) | undefined
  const uploading = new Promise<void>((r) => {
    release = r
  })
  const submitted: string[] = []
  const client: IntakeClient = {
    submit: async ({ idempotencyKey }) => {
      submitted.push(idempotencyKey)
      if (idempotencyKey === "slow") await uploading
      return { id: "server-" + idempotencyKey }
    },
  }
  // A long backoff: if anything is sent it must be the rerun, not a timer.
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [60_000] })
  const first = flusher.flush()
  // The user submits while "slow" is still uploading.
  await q.enqueue(fakeItem("fresh"))
  const second = flusher.flush()
  release?.()
  await Promise.all([first, second])
  expect(submitted).toEqual(["slow", "fresh"])
  expect(await q.all()).toEqual([])
  expect(flusher.status().pending).toBe(0)
  flusher.stop()
})

// The rerun pass exists for the report enqueued mid-flight. It used to sweep
// everything, so a report that had just failed in the first pass was sent
// again immediately — skipping its backoff and burning one of its attempts.
test("the rerun pass skips items whose backoff has not elapsed", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("bad"))
  await q.enqueue(fakeItem("slow"))
  let release: (() => void) | undefined
  const uploading = new Promise<void>((r) => {
    release = r
  })
  const submitted: string[] = []
  const client: IntakeClient = {
    submit: async ({ idempotencyKey }) => {
      submitted.push(idempotencyKey)
      if (idempotencyKey === "bad") {
        const err = new Error("503") as Error & { status?: number; retryable?: boolean }
        err.status = 503
        err.retryable = true
        throw err
      }
      if (idempotencyKey === "slow") await uploading
      return { id: "server-" + idempotencyKey }
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [60_000] })
  const first = flusher.flush()
  // "bad" has failed and "slow" is uploading when the user submits again.
  await q.enqueue(fakeItem("fresh"))
  const second = flusher.flush()
  release?.()
  await Promise.all([first, second])
  // "fresh" went out on the rerun; "bad" was not retried inside its backoff.
  expect(submitted).toEqual(["bad", "slow", "fresh"])
  const remaining = await q.all()
  expect(remaining.map((i) => [i.id, i.attempts])).toEqual([["bad", 1]])
  // The skipped item still counts as pending with a retry owed to it.
  expect(flusher.status().pending).toBe(1)
  flusher.stop()
})

// A report queued while offline was deleted after `maxAttempts` failed sends
// (about 15 minutes with the default ladder) although the wizard had already
// told the user it was sent. Being offline says nothing about the report.
test("offline failures never use up maxAttempts", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("offline"))
  const dropped: unknown[] = []
  let calls = 0
  const client: IntakeClient = {
    submit: async () => {
      calls += 1
      throw new TypeError("Network request failed")
    },
  }
  const flusher = createQueueFlusher({
    queue: q,
    client,
    backoffMs: [1],
    maxAttempts: 2,
    onDrop: (info) => dropped.push(info),
  })
  await flusher.flush()
  await new Promise((r) => setTimeout(r, 80))
  flusher.stop()
  // Well past maxAttempts, and it is still there.
  expect(calls).toBeGreaterThan(2)
  expect(dropped).toHaveLength(0)
  const items = await q.all()
  expect(items.map((i) => [i.id, i.attempts])).toEqual([["offline", 0]])
})

// Not counting offline failures must not turn into "retry at the first
// ladder step forever": the delay still has to grow.
test("an offline device backs off instead of spinning", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("offline"))
  let calls = 0
  const client: IntakeClient = {
    submit: async () => {
      calls += 1
      throw new TypeError("Network request failed")
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [1, 1, 60_000] })
  await flusher.flush()
  await new Promise((r) => setTimeout(r, 120))
  flusher.stop()
  // Two quick retries, then the ladder's long step. A flat 1 ms retry would
  // have run dozens of times by now.
  expect(calls).toBeLessThanOrEqual(3)
})

// Every foreground / connectivity event calls flush(). Those calls used to
// ignore backoff on their first pass, so a server having a bad minute had a
// report's attempts burned by the user switching apps.
test("an outside flush does not resend a report the server just refused", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("bad"))
  let calls = 0
  const client: IntakeClient = {
    submit: async () => {
      calls += 1
      throw Object.assign(new Error("503"), { status: 503, retryable: true })
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [60_000] })
  await flusher.flush()
  await flusher.flush()
  await flusher.flush()
  flusher.stop()
  expect(calls).toBe(1)
  expect((await q.all()).map((i) => i.attempts)).toEqual([1])
  expect(flusher.status().pending).toBe(1)
  expect(flusher.status().lastError).toContain("503")
})

// The connectivity listener calls flush() when the device comes back online.
// A report that only failed because there was no network must go out then,
// not after whatever is left of a two-minute backoff.
test("an outside flush resends a report that failed offline straight away", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("offline"))
  let online = false
  const client: IntakeClient = {
    submit: async () => {
      if (!online) throw new TypeError("Network request failed")
      return { id: "server" }
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [60_000] })
  await flusher.flush()
  expect(await q.all()).toHaveLength(1)
  online = true
  await flusher.flush()
  flusher.stop()
  expect(await q.all()).toEqual([])
  expect(flusher.status()).toEqual({ pending: 0, lastError: null })
})

// A 429 is the server asking for a pause, not a verdict on the report. It was
// counted toward maxAttempts and its Retry-After was ignored.
test("a 429 keeps the report and waits for Retry-After before the next try", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("limited"))
  const dropped: unknown[] = []
  const callTimes: number[] = []
  const client: IntakeClient = {
    submit: async () => {
      callTimes.push(Date.now())
      if (callTimes.length === 1) {
        throw Object.assign(new Error("rate limited"), {
          status: 429,
          retryable: true,
          retryAfterMs: 60,
        })
      }
      return { id: "server" }
    },
  }
  const flusher = createQueueFlusher({
    queue: q,
    client,
    // Shorter than Retry-After: the server's number has to win.
    backoffMs: [1],
    maxAttempts: 1,
    onDrop: (info) => dropped.push(info),
  })
  await flusher.flush()
  expect(dropped).toHaveLength(0)
  expect((await q.all()).map((i) => i.attempts)).toEqual([0])
  // An outside trigger inside the window must not hit the server again.
  await flusher.flush()
  expect(callTimes).toHaveLength(1)
  await new Promise((r) => setTimeout(r, 200))
  flusher.stop()
  expect(callTimes).toHaveLength(2)
  expect((callTimes[1] ?? 0) - (callTimes[0] ?? 0)).toBeGreaterThanOrEqual(55)
  expect(await q.all()).toEqual([])
})

test("a 429 without Retry-After falls back to the backoff ladder", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("limited"))
  let calls = 0
  const client: IntakeClient = {
    submit: async () => {
      calls += 1
      if (calls === 1) throw Object.assign(new Error("rate limited"), { status: 429 })
      return { id: "server" }
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [5], maxAttempts: 1 })
  await flusher.flush()
  expect(await q.all()).toHaveLength(1)
  await new Promise((r) => setTimeout(r, 80))
  flusher.stop()
  expect(calls).toBe(2)
  expect(await q.all()).toEqual([])
})

// React StrictMode runs an effect's setup, cleanup, setup. The cleanup calls
// stop(); without a way back the flusher stayed dead and nothing was sent
// until the app was relaunched.
test("start() after stop() lets the flusher send again", async () => {
  memory.clear()
  const q = createQueueStorage({ maxReports: 10, maxBytes: 1024 })
  await q.enqueue(fakeItem("a"))
  const submitted: string[] = []
  const client: IntakeClient = {
    submit: async ({ idempotencyKey }) => {
      submitted.push(idempotencyKey)
      return { id: "server" }
    },
  }
  const flusher = createQueueFlusher({ queue: q, client, backoffMs: [1] })
  flusher.stop()
  await flusher.flush()
  expect(submitted).toEqual([])
  flusher.start()
  await flusher.flush()
  flusher.stop()
  expect(submitted).toEqual(["a"])
  expect(await q.all()).toEqual([])
})
