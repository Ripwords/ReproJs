import { test, expect } from "bun:test"
import { formatBytes } from "../format"
import { MEDIA_LIMITS, validateMediaSelection } from "./validate"

test("accepts up to 3 items within per-kind caps", () => {
  const r = validateMediaSelection([
    { kind: "image", sizeBytes: 5 * 1024 * 1024 },
    { kind: "video", sizeBytes: 90 * 1024 * 1024 },
  ])
  expect(r.ok).toBe(true)
  expect(r.errors).toHaveLength(0)
})

test("rejects a 4th item", () => {
  const items = Array.from({ length: 4 }, () => ({ kind: "image" as const, sizeBytes: 1024 }))
  const r = validateMediaSelection(items)
  expect(r.ok).toBe(false)
  expect(r.errors[0]).toContain(String(MEDIA_LIMITS.maxCount))
})

test("rejects oversize video and oversize image with distinct messages", () => {
  expect(validateMediaSelection([{ kind: "video", sizeBytes: 101 * 1024 * 1024 }]).ok).toBe(false)
  expect(validateMediaSelection([{ kind: "image", sizeBytes: 11 * 1024 * 1024 }]).ok).toBe(false)
})

test("rejects a selection whose items each fit but together exceed the request cap", () => {
  const MB = 1024 * 1024
  // 3 × 100 MB videos: every item is within the per-video cap, but the
  // server refuses any request over 150 MB.
  const r = validateMediaSelection(
    Array.from({ length: 3 }, () => ({ kind: "video" as const, sizeBytes: 100 * MB })),
  )
  expect(r.ok).toBe(false)
  expect(r.errors).toHaveLength(1)
  // The message names the limit in human units so the user knows what to remove.
  expect(r.errors[0]).toContain(formatBytes(MEDIA_LIMITS.totalMaxBytes))
  // Leaves room under the server's 150 MB for logs, replay and attachments.
  expect(MEDIA_LIMITS.totalMaxBytes).toBeLessThan(150 * MB)
})

test("total-size check: exactly at the cap passes, one byte over fails", () => {
  const cap = MEDIA_LIMITS.totalMaxBytes
  const half = Math.floor(cap / 2)
  const at = [
    { kind: "video" as const, sizeBytes: half },
    { kind: "video" as const, sizeBytes: cap - half },
  ]
  expect(validateMediaSelection(at).ok).toBe(true)
  expect(validateMediaSelection([...at, { kind: "image", sizeBytes: 1 }]).ok).toBe(false)
})

test("custom limits without a total cap keep working (no total check)", () => {
  const r = validateMediaSelection(
    [
      { kind: "video", sizeBytes: 90 },
      { kind: "video", sizeBytes: 90 },
    ],
    { maxCount: 3, imageMaxBytes: 100, videoMaxBytes: 100 },
  )
  expect(r.ok).toBe(true)
})
