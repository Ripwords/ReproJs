import { describe, expect, test } from "bun:test"
import { EventType, type RecorderEvent } from "./types"
import { gzipEvents } from "./compress"

function makeEvent(i: number, size = 50): RecorderEvent {
  return {
    type: EventType.Meta,
    data: { href: "x".repeat(size), width: 800, height: 600 },
    timestamp: i,
  }
}

async function gunzip(bytes: Uint8Array): Promise<string> {
  const ds = new DecompressionStream("gzip")
  const stream = new Blob([bytes]).stream().pipeThrough(ds)
  const text = await new Response(stream).text()
  return text
}

describe("gzipEvents", () => {
  test("round-trip produces original JSON", async () => {
    const events = [makeEvent(1), makeEvent(2), makeEvent(3)]
    const result = await gzipEvents(events, { maxBytes: 1_000_000 })
    expect(result.truncated).toBe(false)
    expect(result.droppedEvents).toBe(0)
    if (!result.bytes) throw new Error("expected bytes")
    const decoded = JSON.parse(await gunzip(result.bytes)) as RecorderEvent[]
    expect(decoded).toEqual(events)
  })

  test("returns empty gzip for empty event list", async () => {
    const result = await gzipEvents([], { maxBytes: 1_000_000 })
    if (!result.bytes) throw new Error("expected bytes")
    const decoded = JSON.parse(await gunzip(result.bytes)) as RecorderEvent[]
    expect(decoded).toEqual([])
  })

  test("truncates oldest events when over maxBytes and reports droppedEvents", async () => {
    const events = Array.from({ length: 200 }, (_, i) => makeEvent(i, 200))
    const result = await gzipEvents(events, { maxBytes: 500, maxRetries: 5 })
    expect(result.truncated).toBe(true)
    expect(result.droppedEvents).toBeGreaterThan(0)
    if (!result.bytes) throw new Error("expected bytes for this size")
    expect(result.bytes.length).toBeLessThanOrEqual(500)
  })

  test("returns null bytes (no throw) when CompressionStream is unavailable", async () => {
    const original = globalThis.CompressionStream
    // Safari < 16.4 / Firefox < 113 have no CompressionStream at all.
    ;(globalThis as { CompressionStream?: unknown }).CompressionStream = undefined
    try {
      const result = await gzipEvents([makeEvent(1)], { maxBytes: 1_000_000 })
      expect(result.bytes).toBeNull()
      expect(result.eventCount).toBe(1)
    } finally {
      globalThis.CompressionStream = original
    }
  })

  test("returns null bytes when unable to fit after max retries", async () => {
    const events = Array.from({ length: 10 }, (_, i) => makeEvent(i, 10_000))
    const result = await gzipEvents(events, { maxBytes: 100, maxRetries: 3 })
    expect(result.bytes).toBeNull()
    expect(result.truncated).toBe(true)
  })
  // Incompressible payload so the gzip size tracks the event count.
  let seed = 123456789
  function noise(n: number): string {
    let out = ""
    let x = seed++
    for (let i = 0; i < n; i++) {
      x = (x * 1103515245 + 12345) & 0x7fffffff
      out += String.fromCharCode(33 + (x % 90))
    }
    return out
  }
  function snapshotPair(ts: number, size: number): RecorderEvent[] {
    return [
      { type: EventType.Meta, data: { href: "http://x/", width: 1, height: 1 }, timestamp: ts },
      {
        type: EventType.FullSnapshot,
        data: {
          node: { type: 0, id: 1, childNodes: [] },
          initialOffset: { left: 0, top: 0 },
          pad: noise(size),
        },
        timestamp: ts,
      } as unknown as RecorderEvent,
    ]
  }
  function incremental(ts: number, size: number): RecorderEvent {
    return {
      type: EventType.Custom,
      data: { tag: "e", payload: { pad: noise(size) } },
      timestamp: ts,
    }
  }
  async function decode(bytes: Uint8Array | null): Promise<RecorderEvent[]> {
    if (!bytes) throw new Error("expected bytes")
    return JSON.parse(await gunzip(bytes)) as RecorderEvent[]
  }

  test("over the cap with two snapshots: cuts to the newer Meta + FullSnapshot pair, never mid-segment", async () => {
    const events = [
      ...snapshotPair(0, 200),
      ...Array.from({ length: 30 }, (_, i) => incremental(1 + i, 200)),
      ...snapshotPair(100, 200),
      ...Array.from({ length: 5 }, (_, i) => incremental(101 + i, 200)),
    ]
    const result = await gzipEvents(events, { maxBytes: 3_000 })
    const decoded = await decode(result.bytes)
    expect(decoded[0]?.type).toBe(EventType.Meta)
    expect(decoded[0]?.timestamp).toBe(100)
    expect(decoded[1]?.type).toBe(EventType.FullSnapshot)
    expect(decoded.length).toBe(7)
    expect(result.truncated).toBe(true)
    expect(result.droppedEvents).toBe(32)
    expect(result.eventCount).toBe(7)
  })

  test("over the cap with a single snapshot: keeps the baseline and trims the tail instead", async () => {
    const events = [
      ...snapshotPair(0, 200),
      ...Array.from({ length: 40 }, (_, i) => incremental(1 + i, 200)),
    ]
    const result = await gzipEvents(events, { maxBytes: 4_000, maxRetries: 10 })
    const decoded = await decode(result.bytes)
    expect(decoded[0]?.type).toBe(EventType.Meta)
    expect(decoded[1]?.type).toBe(EventType.FullSnapshot)
    expect(decoded.length).toBeGreaterThan(2)
    // Survivors are the oldest incrementals, contiguous from the snapshot.
    expect(decoded.slice(2).map((e) => e.timestamp)).toEqual(
      Array.from({ length: decoded.length - 2 }, (_, i) => 1 + i),
    )
    expect(result.truncated).toBe(true)
    expect(result.droppedEvents).toBe(events.length - decoded.length)
  })

  test("a snapshot that alone exceeds the cap yields bytes: null, not a baseline-less replay", async () => {
    const events = [...snapshotPair(0, 5_000), incremental(1, 10), incremental(2, 10)]
    const result = await gzipEvents(events, { maxBytes: 1_000, maxRetries: 10 })
    expect(result.bytes).toBeNull()
    expect(result.truncated).toBe(true)
  })
})
