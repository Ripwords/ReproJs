import { test, expect } from "bun:test"
import { safeStringify, scrubString, DEFAULT_STRING_REDACTORS } from "./serialize"

// Regression guard for the iOS/Expo intake outage: a serializer that returns
// anything other than a string lands as `null` in the JSON-serialized logs
// payload, which the intake API rejects with 400 "Invalid logs payload".
test("safeStringify always returns a string, for every input shape", () => {
  const inputs: unknown[] = [
    undefined,
    null,
    () => {},
    Math.max, // a native function stringifies differently from a user one
    Symbol("s"),
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    0,
    "",
    "hi",
    true,
    10n,
    new Error("boom"),
    new Uint8Array([1, 2, 3]),
    { a: 1 },
    [1, undefined, () => {}],
    new Date(0),
    new Map([["a", 1]]),
    new Set([1]),
  ]
  for (const v of inputs) {
    expect(typeof safeStringify(v)).toBe("string")
  }
})

test("safeStringify survives circular references", () => {
  const a: Record<string, unknown> = { name: "a" }
  a.self = a
  expect(typeof safeStringify(a)).toBe("string")
  expect(safeStringify(a)).toContain("[Circular]")
})

test("safeStringify labels the values JSON.stringify drops", () => {
  expect(safeStringify(undefined)).toBe("undefined")
  expect(safeStringify(() => {})).toBe("[Function]")
  expect(safeStringify(Symbol("tok"))).toContain("Symbol")
  expect(safeStringify(Number.NaN)).toBe("NaN")
})

test("scrubString redacts known secret shapes", () => {
  const out = scrubString("Bearer abc123def456", DEFAULT_STRING_REDACTORS)
  expect(out).not.toContain("abc123def456")
  expect(out).toContain("REDACTED")
})

// CodeQL js/polynomial-redos. The JWT redactor's `[A-Za-z0-9_-]+\.` could be
// entered at every offset of a long `eyJeyJeyJ…` run, each attempt scanning to
// the end before failing — quadratic. Measured before the fix: 6k chars 8ms,
// 24k chars 112ms, 60k chars 655ms. Console args are host-app data, and the
// Expo collector now runs these redactors on every logged argument.
test("JWT redactor stays linear on adversarial repetition", () => {
  const evil = "eyJ".repeat(20_000)
  const started = performance.now()
  const out = scrubString(evil, DEFAULT_STRING_REDACTORS)
  const elapsed = performance.now() - started
  expect(out).toBe(evil) // nothing to redact — there is no JWT here
  expect(elapsed).toBeLessThan(50)
})

test("JWT redactor still redacts real tokens", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123_def"
  expect(scrubString(`token: ${jwt}`, DEFAULT_STRING_REDACTORS)).toBe("token: REDACTED")
  expect(scrubString(`{"t":"${jwt}"}`, DEFAULT_STRING_REDACTORS)).toContain("REDACTED")
  expect(scrubString(`{"t":"${jwt}"}`, DEFAULT_STRING_REDACTORS)).not.toContain("eyJhbGci")
})

// ---------------------------------------------------------------------------
// Bounded serialization. safeStringify runs synchronously inside the host
// app's console.log call, so its cost must not scale with the object graph.
// ---------------------------------------------------------------------------

test("small plain values serialize exactly like JSON.stringify", () => {
  const samples: unknown[] = [
    {},
    [],
    { a: 1, b: "x", c: true, d: null },
    { nested: { deep: [1, 2, { k: "v" }] }, empty: {}, list: [] },
    [1, "two", null, undefined, Number.NaN, [3, [4]]],
    { skip: undefined, sym: Symbol("s"), keep: 0 },
    { 'quote"key': 'va"lue\n', "uni✓": "é" },
    { when: new Date(0), custom: { toJSON: () => ({ replaced: true }) } },
    new Date(86_400_000),
    { map: new Map([["a", 1]]), set: new Set([1]) },
    Object.assign(Object.create({ inherited: 1 }), { own: 2 }),
  ]
  for (const v of samples) {
    expect(safeStringify(v)).toBe(JSON.stringify(v))
  }
})

test("nested functions and bigints keep their existing labels", () => {
  expect(safeStringify({ f: () => 1, n: 10n, list: [() => 1] })).toBe(
    '{"f":"[Function]","n":"10","list":["[Function]"]}',
  )
})

test("stops reading a wide object instead of touching every property", () => {
  let reads = 0
  const wide: Record<string, unknown> = {}
  for (let i = 0; i < 5_000; i++) {
    Object.defineProperty(wide, `k${i}`, {
      enumerable: true,
      get() {
        reads++
        return i
      },
    })
  }
  const out = safeStringify(wide)
  expect(reads).toBeLessThanOrEqual(200)
  expect(out).toContain('"k0":0')
  // The cut is visible to whoever reads the log.
  expect(out).toContain("more")
})

test("stops walking a huge array of objects once the output budget is spent", () => {
  let reads = 0
  const row = (i: number) => ({
    get id() {
      reads++
      return i
    },
    name: `node${i}`,
  })
  const big = { children: Array.from({ length: 50_000 }, (_, i) => row(i)) }
  const out = safeStringify(big, 1_000)
  expect(reads).toBeLessThan(200)
  expect(out.length).toBeLessThan(1_500)
  expect(out).toContain('"id":0')
})

test("very deep nesting is cut at a depth limit instead of failing the whole value", () => {
  let deep: Record<string, unknown> = { leaf: true }
  for (let i = 0; i < 20_000; i++) deep = { child: deep }
  const out = safeStringify({ top: "visible", deep })
  expect(out).toContain('"top":"visible"')
  expect(out).not.toBe("[Unserializable]")
  expect(out).toContain("[Object]")
  expect(out.length).toBeLessThan(500)
})

test("a huge string is not serialized in full", () => {
  const out = safeStringify("x".repeat(2_000_000), 1_000)
  expect(out.length).toBeLessThan(1_100)
  expect(out.startsWith('"xxx')).toBe(true)
  // …but strings under the budget are untouched.
  expect(safeStringify("short", 1_000)).toBe('"short"')
})

test("DOM nodes and window are printed as a label, not walked", () => {
  class HTMLDivElement {
    nodeType = 1
    nodeName = "DIV"
    // Framework expandos hang whole component trees off DOM nodes.
    __reactFiber = { huge: "x".repeat(10_000) }
  }
  const win: Record<string, unknown> = { document: {}, secret: "s3cret" }
  win.window = win
  expect(safeStringify(new HTMLDivElement())).toBe("[HTMLDivElement]")
  expect(safeStringify({ el: new HTMLDivElement(), w: win })).toBe(
    '{"el":"[HTMLDivElement]","w":"[Window]"}',
  )
  // Plain data that merely has similar field names is still data.
  expect(safeStringify({ nodeType: 1, nodeName: "DIV" })).toBe('{"nodeType":1,"nodeName":"DIV"}')
})

test("a throwing getter or Proxy trap yields a string, never an exception", () => {
  const bomb = {
    get boom(): never {
      throw new Error("getter exploded")
    },
  }
  const proxy = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error("trap exploded")
      },
    },
  )
  expect(safeStringify(bomb)).toBe("[Unserializable]")
  expect(safeStringify({ wrapped: proxy })).toBe("[Unserializable]")
})
