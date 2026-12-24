import { test, expect } from "bun:test"
import { MAX_DWELL_MS, MIN_DWELL_MS, dwellMs } from "./dwell"

// The intake schema is `_dwellMs: z.number().int().min(0).max(86_400_000)`
// (packages/shared/src/reports.ts) and the anti-abuse gate refuses anything
// under 1500. A value outside that window is a 400, and a 400 drops the report.
const OPENED = 1_700_000_000_000

test("a normal dwell is the time since the wizard opened", () => {
  expect(dwellMs(OPENED, OPENED + 12_345)).toBe(12_345)
})

test("a wizard left open for more than a day is capped at the server maximum", () => {
  expect(MAX_DWELL_MS).toBe(86_400_000)
  expect(dwellMs(OPENED, OPENED + 86_400_001)).toBe(86_400_000)
  expect(dwellMs(OPENED, OPENED + 3 * 86_400_000)).toBe(86_400_000)
})

test("a submit faster than the gate is raised to the minimum", () => {
  expect(MIN_DWELL_MS).toBe(1500)
  expect(dwellMs(OPENED, OPENED + 200)).toBe(1500)
})

test("a clock that went backwards does not produce a negative dwell", () => {
  expect(dwellMs(OPENED, OPENED - 60_000)).toBe(1500)
})

test("an unknown open time falls back to the minimum", () => {
  expect(dwellMs(null, OPENED)).toBe(1500)
  expect(dwellMs(Number.NaN, OPENED)).toBe(1500)
})

test("the result is always a whole number", () => {
  expect(dwellMs(OPENED, OPENED + 2000.7)).toBe(2001)
})
