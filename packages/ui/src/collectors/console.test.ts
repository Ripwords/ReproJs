import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { createConsoleCollector } from "./console"

let hdWindow: {
  Event: typeof globalThis.Event
  ErrorEvent: typeof globalThis.ErrorEvent
} | null = null

beforeAll(async () => {
  const { Window } = await import("happy-dom")
  const win = new Window()
  Object.assign(globalThis, { window: win, document: win.document })
  hdWindow = win as unknown as typeof hdWindow
})

describe("console collector", () => {
  const created: Array<ReturnType<typeof createConsoleCollector>> = []
  afterEach(() => {
    for (const c of created.splice(0)) c.stop()
  })

  test("captures console.log with level 'log'", () => {
    const c = createConsoleCollector({})
    created.push(c)
    c.start({ maxEntries: 10, maxArgBytes: 1000, maxEntryBytes: 10_000 })
    console.log("hello", 42)
    const snap = c.snapshot()
    expect(snap.length).toBe(1)
    expect(snap[0]?.level).toBe("log")
    expect(snap[0]?.args[0]).toContain("hello")
    expect(snap[0]?.args[1]).toBe("42")
  })

  test("console.error includes stack", () => {
    const c = createConsoleCollector({})
    created.push(c)
    c.start({})
    console.error("boom")
    expect(c.snapshot()[0]?.stack).toBeDefined()
  })

  test("console.log does NOT capture stack", () => {
    const c = createConsoleCollector({})
    created.push(c)
    c.start({})
    console.log("noisy")
    expect(c.snapshot()[0]?.stack).toBeUndefined()
  })

  test("calls the original console method", () => {
    const orig = console.log
    const seen: unknown[][] = []
    console.log = (...a: unknown[]) => {
      seen.push(a)
    }
    const c = createConsoleCollector({})
    created.push(c)
    c.start({})
    console.log("x")
    expect(seen).toEqual([["x"]])
    console.log = orig
  })

  test("stop restores the original console methods", () => {
    const orig = console.log
    const c = createConsoleCollector({})
    c.start({})
    expect(console.log).not.toBe(orig)
    c.stop()
    expect(console.log).toBe(orig)
  })

  test("ring buffer evicts oldest beyond maxEntries", () => {
    const c = createConsoleCollector({})
    created.push(c)
    c.start({ maxEntries: 3 })
    for (let i = 0; i < 5; i++) console.log(`m-${i}`)
    const snap = c.snapshot()
    expect(snap.length).toBe(3)
  })

  test("captures window 'error' events as level=error", () => {
    const c = createConsoleCollector({})
    created.push(c)
    c.start({})
    const err = new Error("uncaught demo")
    const HD = hdWindow
    if (!HD) throw new Error("happy-dom not initialized")
    window.dispatchEvent(
      new HD.ErrorEvent("error", {
        message: err.message,
        filename: "demo.js",
        lineno: 42,
        colno: 7,
        error: err,
      }),
    )
    const snap = c.snapshot()
    const errEntry = snap.find((e) => e.level === "error")
    expect(errEntry).toBeDefined()
    expect(errEntry?.args[0]).toContain("uncaught demo")
    expect(errEntry?.args[1]).toContain("demo.js:42:7")
    expect(errEntry?.stack).toBeDefined()
  })

  test("captures 'unhandledrejection' events as level=error", () => {
    const c = createConsoleCollector({})
    created.push(c)
    c.start({})
    const reason = new Error("rejected demo")
    const p = Promise.reject(reason)
    // happy-dom doesn't auto-fire unhandledrejection; synthesize the event using
    // happy-dom's Event constructor, then patch promise/reason onto it.
    const HD = hdWindow
    if (!HD) throw new Error("happy-dom not initialized")
    const evt = Object.assign(new HD.Event("unhandledrejection"), { promise: p, reason })
    window.dispatchEvent(evt)
    p.catch(() => {}) // silence the rejection so bun's runner doesn't complain
    const snap = c.snapshot()
    const errEntry = snap.find(
      (e) => e.level === "error" && e.args[0]?.includes("Unhandled promise rejection"),
    )
    expect(errEntry).toBeDefined()
    expect(errEntry?.stack).toBeDefined()
  })

  test("stop removes the window error + unhandledrejection listeners", () => {
    const c = createConsoleCollector({})
    c.start({})
    c.stop()
    // After stop, start a fresh collector — it gets its own listener. Fire one
    // error event; fresh should see exactly one entry (the stopped one adds nothing).
    const fresh = createConsoleCollector({})
    created.push(fresh)
    fresh.start({})
    const HD = hdWindow
    if (!HD) throw new Error("happy-dom not initialized")
    window.dispatchEvent(
      new HD.ErrorEvent("error", { message: "post-stop", error: new Error("x") }),
    )
    const snap = fresh.snapshot()
    const matching = snap.filter((e) => e.level === "error" && e.args[0]?.includes("post-stop"))
    expect(matching.length).toBe(1)
  })
  test("stop leaves console alone when another library patched it after us, and we become a pass-through", () => {
    const orig = console.log
    const seen: unknown[][] = []
    console.log = (...args: unknown[]) => {
      seen.push(args)
    }
    try {
      const c = createConsoleCollector({})
      c.start({})
      const ours = console.log
      // Sentry-style: wraps whatever console.log is current — ours.
      const theirs = (...args: unknown[]) => ours(...args)
      console.log = theirs
      c.stop()
      // Restoring our saved original would have ripped their patch out.
      expect(console.log).toBe(theirs)
      // Other levels, which nobody else touched, are restored.
      expect(console.warn).not.toBe(ours)

      // After stop, the wrapper left in the chain must not inspect arguments.
      let reads = 0
      const arg = {
        get v() {
          reads++
          return 1
        },
      }
      console.log(arg)
      expect(reads).toBe(0)
      expect(seen).toEqual([[arg]])

      // Restarting the same collector records each call once.
      c.start({})
      created.push(c)
      console.log("once")
      expect(c.peek().map((e) => e.args)).toEqual([['"once"']])
    } finally {
      console.log = orig
    }
  })

  test("logging a huge object reads a bounded part of it and still records the call", () => {
    const orig = console.log
    console.log = () => {}
    try {
      const c = createConsoleCollector({})
      created.push(c)
      c.start({})
      let reads = 0
      const rows = Array.from({ length: 100_000 }, (_, i) => ({
        get id() {
          reads++
          return i
        },
      }))
      console.log("state", { rows })
      const entry = c.peek()[0]
      expect(reads).toBeLessThan(500)
      expect(entry?.args[0]).toBe('"state"')
      expect(entry?.args[1]).toContain('{"rows":[{"id":0}')
      // The cut is visible to whoever reads the log.
      expect(entry?.args[1]).toContain('"99900 more"')
    } finally {
      console.log = orig
    }
  })

  test("logging a DOM element or window records a label instead of walking it", () => {
    const orig = console.log
    console.log = () => {}
    try {
      const c = createConsoleCollector({})
      created.push(c)
      c.start({})
      const el = document.createElement("div")
      console.log(el, window)
      expect(c.peek()[0]?.args).toEqual(["[HTMLDivElement]", "[Window]"])
    } finally {
      console.log = orig
    }
  })
})
