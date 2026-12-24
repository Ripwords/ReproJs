import { describe, expect, test } from "bun:test"
import { createInProcessRateLimiter } from "./rate-limit"

describe("createInProcessRateLimiter", () => {
  test("allows up to limit requests in the window", async () => {
    const rl = createInProcessRateLimiter({ perMinute: 3, now: () => 0 })
    expect(await rl.take("user-1")).toEqual({ allowed: true, retryAfterMs: 0 })
    expect(await rl.take("user-1")).toEqual({ allowed: true, retryAfterMs: 0 })
    expect(await rl.take("user-1")).toEqual({ allowed: true, retryAfterMs: 0 })
  })

  test("blocks over-limit requests and reports retryAfter", async () => {
    const rl = createInProcessRateLimiter({ perMinute: 2, now: () => 0 })
    await rl.take("user-1")
    await rl.take("user-1")
    const third = await rl.take("user-1")
    expect(third.allowed).toBe(false)
    expect(third.retryAfterMs).toBeGreaterThan(0)
  })

  test("refills over time (60s window)", async () => {
    let t = 0
    const rl = createInProcessRateLimiter({ perMinute: 2, now: () => t })
    await rl.take("u")
    await rl.take("u")
    expect((await rl.take("u")).allowed).toBe(false)
    t = 60_001
    expect((await rl.take("u")).allowed).toBe(true)
  })

  test("isolates buckets by key", async () => {
    const rl = createInProcessRateLimiter({ perMinute: 1, now: () => 0 })
    expect((await rl.take("a")).allowed).toBe(true)
    expect((await rl.take("a")).allowed).toBe(false)
    expect((await rl.take("b")).allowed).toBe(true)
  })

  /* eslint-disable no-await-in-loop -- requests must run one after another: each asserts on shared DB state */
  test("idle buckets are swept during normal use, so one-off keys don't leak", async () => {
    let t = 0
    const rl = createInProcessRateLimiter({ perMinute: 2, now: () => t })
    // 5,000 one-off callers (think: distinct IPs) that never come back.
    for (let i = 0; i < 5000; i++) await rl.take(`ip-${i}`)
    // Nothing is idle yet, so nothing may be dropped — and a key that is
    // over its limit must stay limited across the sweeps that just ran.
    expect(rl._size()).toBe(5000)
    await rl.take("ip-0")
    expect((await rl.take("ip-0")).allowed).toBe(false)

    // 11 minutes later only one caller is still active. Only take() is
    // called here — never _sweep() — which is exactly what production does.
    t = 11 * 60_000
    for (let i = 0; i < 1000; i++) await rl.take("regular")
    expect(rl._size()).toBe(1)

    // The surviving bucket kept its state: "regular" is still rate limited.
    expect((await rl.take("regular")).allowed).toBe(false)
    // A swept key simply starts over with a full bucket.
    expect(await rl.take("ip-0")).toEqual({ allowed: true, retryAfterMs: 0 })
  })
  /* eslint-enable no-await-in-loop */
})
