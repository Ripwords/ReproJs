import type { ReportIntakeInput, IntakeResponse } from "@reprojs/shared"
import type { QueueItemAttachment } from "./queue/storage"

export interface IntakeSubmitArgs {
  idempotencyKey: string
  input: ReportIntakeInput
  attachments: Array<QueueItemAttachment & { contentType: string }>
  logs?: string
}

export class IntakeError extends Error {
  status: number
  retryable: boolean
  /**
   * A client-side defect that retrying can never resolve — a misconfigured
   * `intakeUrl` (redirect or non-JSON answer). Distinct from a plain
   * network failure (offline), which carries no status and MUST stay
   * retryable so the offline queue keeps working.
   */
  fatal: boolean
  /** The server's `Retry-After`, in milliseconds; null when it sent none. */
  retryAfterMs: number | null
  constructor(
    status: number,
    message: string,
    opts?: { fatal?: boolean; retryable?: boolean; retryAfterMs?: number | null },
  ) {
    super(message)
    this.status = status
    this.fatal = opts?.fatal ?? false
    this.retryable = !this.fatal && (opts?.retryable ?? (status >= 500 || status === 429))
    this.retryAfterMs = opts?.retryAfterMs ?? null
  }
}

/**
 * Milliseconds to wait according to a `Retry-After` header: either whole
 * seconds or an HTTP date. Null when the header is missing or unreadable, so
 * the caller falls back to its own backoff.
 */
export function parseRetryAfter(value: string | null | undefined, now: number): number | null {
  const text = value?.trim()
  if (!text) return null
  if (/^\d+$/.test(text)) return Number(text) * 1000
  // An HTTP date always has letters (day and month names). Requiring them
  // keeps Date.parse from reading "-5" or "1.5" as a date.
  if (!/[a-z]/i.test(text)) return null
  const at = Date.parse(text)
  if (Number.isNaN(at)) return null
  return Math.max(0, at - now)
}

/** Upper bound for one multipart POST. Generous because a report can carry
 *  several megabytes of attachments over a phone uplink, but finite because a
 *  request that never settles used to freeze the whole queue. */
export const DEFAULT_SUBMIT_TIMEOUT_MS = 60_000

export interface IntakeClient {
  submit: (args: IntakeSubmitArgs) => Promise<IntakeResponse>
}

/**
 * Read a local `file://` URI into a real Blob.
 *
 * Uses XMLHttpRequest rather than `fetch` deliberately: XHR is always React
 * Native's own implementation, whereas `globalThis.fetch` is replaced by Expo's
 * WinterCG fetch from SDK 56 onward, and that one does not read `file://`.
 */
function xhrBlobFromUri(uri: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.responseType = "blob"
    xhr.addEventListener("load", () => resolve(xhr.response as Blob))
    xhr.addEventListener("error", () => reject(new Error(`could not read attachment at ${uri}`)))
    xhr.open("GET", uri)
    xhr.send()
  })
}

/**
 * True when `f` is Expo's WinterCG fetch rather than React Native's.
 *
 * Expo tags every global it installs with `Symbol.for('expo.builtin')`
 * (see expo/src/winter/installGlobal.ts). This matters because the two
 * implementations need *different* multipart shapes, and picking the wrong one
 * fails in opposite ways:
 *
 *  - Expo's fetch rejects RN's `{ uri, name, type }` shorthand loudly
 *    ("Unsupported FormDataPart implementation").
 *  - React Native's fetch accepts a Blob but serializes it via
 *    `{...value}` in FormData.getParts(), which yields no file bytes — so the
 *    attachment is dropped *silently* and the report still returns 201.
 *
 * The silent direction is the dangerous one, hence explicit detection rather
 * than try/catch alone.
 */
function isExpoWinterFetch(f: unknown): boolean {
  try {
    return (f as Record<symbol, unknown> | null)?.[Symbol.for("expo.builtin")] === true
  } catch {
    return false
  }
}

/**
 * The file is gone (iOS purged tmp/, the app was updated, the user cleared
 * storage). That is a defect in this one part, not in the report: a title,
 * description and logs with a missing screenshot beat a report that is
 * silently deleted. Only reachable for attachments the queue failed to copy
 * into its own directory.
 */
function warnUnreadable(filename: string, uri: string, reason: string) {
  console.warn(
    `[repro] attachment ${filename} (${uri}) is unreadable and will be left out of the report: ${reason}`,
  )
}

export function createIntakeClient(opts: {
  intakeUrl: string
  fetchImpl?: typeof fetch
  /** Injectable for tests; defaults to an XHR read of the local file. */
  blobFromUri?: (uri: string) => Promise<Blob>
  /**
   * Whether a local `file://` uri still exists. Used on the React Native fetch
   * path, where the native layer streams the file and a purged one fails the
   * whole request. Omit it and the RN path appends every attachment as-is; a
   * check that throws is treated as "exists" so the upload is never blocked
   * by the probe itself.
   */
  fileExists?: (uri: string) => Promise<boolean>
  /** Abort a single POST after this long. Defaults to {@link DEFAULT_SUBMIT_TIMEOUT_MS}. */
  timeoutMs?: number
}): IntakeClient {
  const f = opts.fetchImpl ?? fetch
  const readBlob = opts.blobFromUri ?? xhrBlobFromUri
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SUBMIT_TIMEOUT_MS
  const fileExists = opts.fileExists

  return {
    async submit({ idempotencyKey, input, attachments, logs }) {
      // The two fetch implementations require different multipart shapes for
      // file parts, so build the body per runtime. See isExpoWinterFetch.
      async function buildForm(useBlobParts: boolean): Promise<FormData> {
        const form = new FormData()
        // Both runtimes serialize a plain string part correctly. React Native's
        // FormData does NOT support Blob parts for JSON — it drops them or sends
        // empty bytes — so the report/logs JSON always goes as a string.
        form.append("report", JSON.stringify(input))
        if (logs) {
          form.append("logs", logs)
        }
        let userFileIdx = 0
        for (const a of attachments) {
          const filename =
            a.filename ?? `${a.kind}.${a.contentType === "image/png" ? "png" : "bin"}`
          const field = a.kind === "user-file" ? `attachment[${userFileIdx}]` : a.kind
          if (useBlobParts) {
            // Expo's WinterCG fetch: needs real bytes. A plain Blob, never a
            // File — Expo's installFormDataPatch does `value.name = filename`
            // when `getOwnPropertyDescriptor(value, 'name')` is undefined, and
            // `File.name` is a prototype getter, so that assignment throws
            // "Cannot assign to property 'name' which has only a getter".
            // A Blob has no `name`, so the patch adds one, which is exactly
            // what convertFormDataAsync reads back for the filename.
            let blob: Blob
            try {
              // eslint-disable-next-line no-await-in-loop
              blob = await readBlob(a.uri)
            } catch (err) {
              warnUnreadable(filename, a.uri, (err as Error).message)
              continue
            }
            form.append(field, blob, filename)
          } else {
            // React Native's fetch: its native layer streams the file from the
            // uri. A Blob here would be spread via `{...value}` in
            // FormData.getParts(), losing the bytes and dropping the attachment
            // silently while still returning 201. The flip side is that a
            // missing file fails the whole request natively, with no status,
            // which the flusher retries until the report is dropped — so probe
            // first and leave the part out, same as the Blob path.
            if (fileExists) {
              let exists = true
              try {
                // eslint-disable-next-line no-await-in-loop
                exists = await fileExists(a.uri)
              } catch {
                // The probe failing says nothing about the file; let the
                // upload decide.
              }
              if (!exists) {
                warnUnreadable(filename, a.uri, "file not found")
                continue
              }
            }
            const part = { uri: a.uri, name: filename, type: a.contentType }
            form.append(field, part as unknown as Blob)
          }
          if (a.kind === "user-file") userFileIdx += 1
        }
        return form
      }

      const preferBlobParts = isExpoWinterFetch(f)
      const post = async (form: FormData): Promise<Response> => {
        // One controller per attempt: a request that never settles (captive
        // portal, half-open socket after a network switch) must not hang
        // `submit()` — and with it the flusher's `running` flag — forever.
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          return await f(`${opts.intakeUrl}/reports`, {
            method: "POST",
            body: form as unknown as BodyInit,
            headers: { "idempotency-key": idempotencyKey },
            signal: controller.signal,
          })
        } catch (err) {
          if (controller.signal.aborted) {
            // Says nothing about the report itself; the next flush retries it.
            throw new IntakeError(0, `upload timed out after ${timeoutMs} ms`, {
              retryable: true,
            })
          }
          throw err
        } finally {
          clearTimeout(timer)
        }
      }

      let res: Response
      try {
        res = await post(await buildForm(preferBlobParts))
      } catch (err) {
        // Self-healing safety net for the detectable direction: if the runtime
        // turns out to be Expo's fetch after all, it rejects the uri shorthand
        // loudly during body conversion, before any network I/O. Rebuild with
        // Blob parts and retry once. (The reverse mistake is silent, which is
        // why detection — not this catch — carries the real weight.)
        const message = (err as Error)?.message ?? ""
        if (!preferBlobParts && message.includes("Unsupported FormDataPart")) {
          res = await post(await buildForm(true))
        } else {
          throw err
        }
      }
      // A 3xx means `intakeUrl` does not point at the intake API — typically the
      // dashboard's auth redirect. Most fetch implementations follow it to a 200
      // HTML login page, so without this the failure surfaced much later as a
      // JSON parse error with no status attached.
      if (res.status >= 300 && res.status < 400) {
        throw new IntakeError(
          res.status,
          `intakeUrl redirected (HTTP ${res.status}) — it must end in /api/intake; the SDK appends /reports`,
          { fatal: true },
        )
      }
      if (res.status >= 400) {
        const body = await res.text().catch(() => "")
        throw new IntakeError(res.status, body || res.statusText, {
          retryAfterMs: parseRetryAfter(res.headers?.get("retry-after"), Date.now()),
        })
      }
      const contentType = res.headers.get("content-type") ?? ""
      if (!contentType.includes("json")) {
        const body = await res.text().catch(() => "")
        throw new IntakeError(
          res.status,
          `intakeUrl did not return JSON (content-type: ${contentType || "none"}) — it must end in /api/intake. Got: ${body.slice(0, 120)}`,
          { fatal: true },
        )
      }
      return (await res.json()) as IntakeResponse
    },
  }
}
