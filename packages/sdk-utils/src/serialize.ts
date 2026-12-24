// Shared, total value→string serializer for the web and mobile console
// collectors.
//
// This MUST NOT use TextEncoder/TextDecoder: Hermes (React Native) does not
// provide them, so anything reachable from the Expo SDK has to stay on plain
// string operations. Byte-accurate truncation belongs to the caller (the web
// collector layers `truncate` on top).

export const DEFAULT_STRING_REDACTORS: readonly RegExp[] = [
  // The leading \b and the bounded quantifiers are load-bearing, not style.
  // Unanchored `eyJ[A-Za-z0-9_-]+\.` can be entered at every offset of a long
  // `eyJeyJeyJ…` run, and each attempt scans to the end before failing to find
  // the `.` — quadratic (CodeQL js/polynomial-redos; 60k chars took 655ms).
  // \b collapses those start positions to the one real word boundary, and the
  // upper bounds cap the work at any single position. JWT segments are far
  // below 4000 chars in practice.
  /\beyJ[A-Za-z0-9_-]{1,4000}\.[A-Za-z0-9_-]{1,4000}\.?[A-Za-z0-9_.+/=-]{0,4000}/g,
  /gh[ps]_[A-Za-z0-9]{36,}/g,
  /xox[abp]-[A-Za-z0-9-]+/g,
  /AKIA[0-9A-Z]{16}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
]

export function scrubString(s: string, patterns: readonly RegExp[]): string {
  let out = s
  for (const re of patterns) out = out.replace(re, "REDACTED")
  return out
}

// Bounds for one serialized value. The serializer runs synchronously inside
// the host app's console call, so its cost must not grow with the size of the
// object graph (a logged store, React fiber or DOM node can reach megabytes).
const MAX_DEPTH = 8
const MAX_KEYS = 100
const DEFAULT_MAX_CHARS = 10_000

interface Budget {
  /** Output characters still allowed; the walk stops once this runs out. */
  left: number
  seen: WeakSet<object>
}

/**
 * Serialize an arbitrary console argument to a string.
 *
 * The contract is total: this ALWAYS returns a string, for every input.
 * That is load-bearing, not defensive styling — the intake API validates
 * the logs part with `LogsAttachment`, whose `console[].args` is
 * `z.array(z.string())`. A bare `JSON.stringify` returns the *value*
 * `undefined` for `undefined`, functions, and symbols; those become `null`
 * once the logs payload is JSON-serialized for the wire, the server answers
 * 400 "Invalid logs payload", and the whole report is lost.
 *
 * It is also bounded: values within the limits come out exactly as
 * `JSON.stringify` would print them; beyond `maxChars` of output (or
 * MAX_DEPTH levels / MAX_KEYS entries per container) the rest of the graph is
 * not read at all. The result may run slightly past `maxChars` — callers
 * apply their own final truncation.
 */
export function safeStringify(v: unknown, maxChars: number = DEFAULT_MAX_CHARS): string {
  try {
    return stringifyInner(v, maxChars)
  } catch {
    return "[Unserializable]"
  }
}

function stringifyInner(v: unknown, maxChars: number): string {
  // The values JSON.stringify silently drops. These are the ones that caused
  // the outage, so they are handled first and explicitly.
  if (v === undefined) return "undefined"
  if (v === null) return "null"
  if (typeof v === "function") return "[Function]"
  if (typeof v === "symbol") return v.toString()
  if (typeof v === "number") {
    if (Number.isNaN(v)) return "NaN"
    if (!Number.isFinite(v)) return v > 0 ? "Infinity" : "-Infinity"
    return String(v)
  }
  const budget: Budget = { left: maxChars, seen: new WeakSet<object>() }
  if (typeof v === "string") return quote(v, budget)
  if (typeof v === "boolean" || typeof v === "bigint") return String(v)
  if (v instanceof Error) {
    return `${v.name}: ${v.message}${v.stack ? `\n${v.stack}` : ""}`
  }
  if (ArrayBuffer.isView(v)) {
    return `[${v.constructor.name} byteLength=${v.byteLength}]`
  }
  const label = hostLabel(v)
  if (label) return label
  // walk() returns undefined where JSON.stringify would — e.g. an object
  // whose `toJSON()` returns undefined. Never let a non-string escape.
  return walk(v, "", 0, budget) ?? String(v)
}

/** JSON-quote a string, reading no more of it than the budget allows. */
function quote(s: string, b: Budget): string {
  const out = JSON.stringify(s.length > b.left ? s.slice(0, Math.max(0, b.left)) : s)
  b.left -= out.length
  return out
}

/** `[HTMLDivElement]` / `[Window]` for host objects, whose graphs are huge and useless in a log. */
function hostLabel(o: object): string | null {
  const h = o as {
    window?: unknown
    nodeType?: unknown
    nodeName?: unknown
    constructor?: { name?: unknown }
  }
  if (h.window === o) return "[Window]"
  if (typeof h.nodeType !== "number" || typeof h.nodeName !== "string") return null
  const name = h.constructor?.name
  // A plain object that happens to have these fields is data, not a node.
  return typeof name === "string" && name && name !== "Object" ? `[${name}]` : null
}

/**
 * Budgeted equivalent of JSON.stringify for one nested value. Returns the JSON
 * text, or undefined where JSON.stringify would omit the value.
 */
function walk(value: unknown, key: string, depth: number, b: Budget): string | undefined {
  let v = value
  if (typeof v === "object" && v !== null) {
    const toJSON = (v as { toJSON?: unknown }).toJSON
    if (typeof toJSON === "function") v = toJSON.call(v, key)
  }
  if (v === null) return spend("null", b)
  switch (typeof v) {
    case "string":
      return quote(v, b)
    case "number":
      return spend(Number.isFinite(v) ? String(v) : "null", b)
    case "boolean":
      return spend(String(v), b)
    case "bigint":
      return quote(String(v), b)
    case "function":
      return quote("[Function]", b)
    case "object":
      break
    default:
      return undefined // undefined, symbol
  }
  const o = v as Record<string, unknown>
  if (b.seen.has(o)) return quote("[Circular]", b)
  b.seen.add(o)
  const label = hostLabel(o)
  if (label) return quote(label, b)
  const isArray = Array.isArray(o)
  if (depth >= MAX_DEPTH) return quote(isArray ? "[Array]" : "[Object]", b)
  const keys = isArray ? null : Object.keys(o)
  const total = keys ? keys.length : (o as unknown as unknown[]).length
  const parts: string[] = []
  b.left -= 2
  let i = 0
  for (; i < total && i < MAX_KEYS && b.left > 0; i++) {
    const k = keys ? (keys[i] ?? "") : String(i)
    const child = walk(o[k], k, depth + 1, b)
    if (!keys) parts.push(child ?? spend("null", b))
    else if (child !== undefined) parts.push(`${quote(k, b)}:${child}`)
  }
  if (i < total) {
    const more = quote(`${total - i} more`, b)
    parts.push(keys ? `"…":${more}` : more)
  }
  return isArray ? `[${parts.join(",")}]` : `{${parts.join(",")}}`
}

function spend(text: string, b: Budget): string {
  b.left -= text.length
  return text
}
