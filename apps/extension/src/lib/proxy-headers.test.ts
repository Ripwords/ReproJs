import { describe, expect, test } from "bun:test"
import { forwardedHeaders } from "./proxy-headers"

const TAB = "https://app.example"

describe("forwardedHeaders", () => {
  // The SDK sends one Idempotency-Key per report and reuses it on retry. If
  // the worker drops it, a retry through the extension files a second report.
  test("forwards Idempotency-Key whatever its case", () => {
    for (const name of ["idempotency-key", "Idempotency-Key", "IDEMPOTENCY-KEY"]) {
      expect(forwardedHeaders({ [name]: "rep_123" }, { tabOrigin: TAB, isFormData: true })).toEqual(
        { "idempotency-key": "rep_123", "x-repro-origin": TAB },
      )
    }
  })

  test("forwards content-type for a non-FormData body, whatever its case", () => {
    expect(
      forwardedHeaders(
        { "Content-Type": "application/json" },
        { tabOrigin: TAB, isFormData: false },
      ),
    ).toEqual({ "content-type": "application/json", "x-repro-origin": TAB })
  })

  // fetch must write the multipart boundary itself.
  test("drops content-type for a FormData body", () => {
    expect(
      forwardedHeaders(
        { "content-type": "multipart/form-data; boundary=x", "idempotency-key": "k" },
        { tabOrigin: TAB, isFormData: true },
      ),
    ).toEqual({ "idempotency-key": "k", "x-repro-origin": TAB })
  })

  test("x-repro-origin always comes from the tab, never from the page", () => {
    for (const name of ["x-repro-origin", "X-Repro-Origin"]) {
      const out = forwardedHeaders(
        { [name]: "https://victim.example" },
        { tabOrigin: TAB, isFormData: false },
      )
      expect(out).toEqual({ "x-repro-origin": TAB })
    }
  })

  test("drops every header that is not on the allowlist", () => {
    const out = forwardedHeaders(
      {
        authorization: "Bearer x",
        cookie: "sid=1",
        "x-forwarded-for": "1.2.3.4",
        origin: "https://victim.example",
        "idempotency-key-2": "nope",
      },
      { tabOrigin: TAB, isFormData: false },
    )
    expect(out).toEqual({ "x-repro-origin": TAB })
  })

  // The message comes from page JavaScript. A value fetch() refuses would
  // throw and lose the whole report, so a bad key is dropped, not forwarded.
  test("drops an Idempotency-Key that is not a plain short token", () => {
    const opts = { tabOrigin: TAB, isFormData: true }
    const onlyOrigin = { "x-repro-origin": TAB }
    expect(forwardedHeaders({ "idempotency-key": "a\r\nx-evil: 1" }, opts)).toEqual(onlyOrigin)
    expect(forwardedHeaders({ "idempotency-key": "" }, opts)).toEqual(onlyOrigin)
    expect(forwardedHeaders({ "idempotency-key": "k".repeat(256) }, opts)).toEqual(onlyOrigin)
    expect(forwardedHeaders({ "idempotency-key": "clé" }, opts)).toEqual(onlyOrigin)
    expect(
      forwardedHeaders({ "idempotency-key": 42 } as unknown as Record<string, string>, opts),
    ).toEqual(onlyOrigin)
    // A UUID and the SDK's time-random ids both pass.
    expect(
      forwardedHeaders({ "idempotency-key": "3f2b8c1e-9a4d-4e7b-8c2f-1a2b3c4d5e6f" }, opts),
    ).toEqual({ "idempotency-key": "3f2b8c1e-9a4d-4e7b-8c2f-1a2b3c4d5e6f", ...onlyOrigin })
  })

  test("tolerates a missing or malformed header bag", () => {
    const opts = { tabOrigin: TAB, isFormData: false }
    expect(forwardedHeaders(undefined, opts)).toEqual({ "x-repro-origin": TAB })
    expect(forwardedHeaders(null as unknown as undefined, opts)).toEqual({ "x-repro-origin": TAB })
    expect(forwardedHeaders("nope" as unknown as undefined, opts)).toEqual({
      "x-repro-origin": TAB,
    })
  })
})
