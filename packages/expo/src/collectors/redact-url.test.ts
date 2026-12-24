import { test, expect } from "bun:test"
import { redactUrlSecrets } from "./redact-url"

test("redacts the value of sensitive query params and keeps the rest", () => {
  expect(redactUrlSecrets("https://api.test/v1/me?access_token=abc123&page=2")).toBe(
    "https://api.test/v1/me?access_token=REDACTED&page=2",
  )
})

test("matches param names whatever their case or encoding", () => {
  expect(redactUrlSecrets("https://api.test/x?Access_Token=abc")).toBe(
    "https://api.test/x?Access_Token=REDACTED",
  )
  // %5F is "_": still access_token once decoded.
  expect(redactUrlSecrets("https://api.test/x?access%5Ftoken=abc")).toBe(
    "https://api.test/x?access%5Ftoken=REDACTED",
  )
})

test("redacts every occurrence of a repeated param", () => {
  expect(redactUrlSecrets("https://api.test/x?token=a&token=b&ok=1")).toBe(
    "https://api.test/x?token=REDACTED&token=REDACTED&ok=1",
  )
})

test("a value containing '=' is redacted whole", () => {
  expect(redactUrlSecrets("https://api.test/x?signature=YWJj==&ok=1")).toBe(
    "https://api.test/x?signature=REDACTED&ok=1",
  )
})

test("does not touch params that only contain a sensitive word", () => {
  const url = "https://api.test/x?tokenize=yes&mycode=7&q=password"
  expect(redactUrlSecrets(url)).toBe(url)
})

// OAuth implicit flow and many deep links carry the token after the '#'.
test("redacts sensitive params in the fragment", () => {
  expect(redactUrlSecrets("myapp://cb#access_token=abc&expires_in=3600")).toBe(
    "myapp://cb#access_token=REDACTED&expires_in=3600",
  )
  expect(redactUrlSecrets("https://app.test/#/reset?token=abc&step=2")).toBe(
    "https://app.test/#/reset?token=REDACTED&step=2",
  )
})

test("keeps the fragment when only the query is sensitive", () => {
  expect(redactUrlSecrets("https://api.test/x?api_key=k#section")).toBe(
    "https://api.test/x?api_key=REDACTED#section",
  )
})

test("redacts credentials written into the url", () => {
  expect(redactUrlSecrets("https://alice:s3cret@api.test/x?page=1")).toBe(
    "https://REDACTED@api.test/x?page=1",
  )
  // An '@' later in the path or query is not credentials.
  const url = "https://api.test/users/a@b.com?email=a@b.com"
  expect(redactUrlSecrets(url)).toBe(url)
})

test("leaves urls with nothing sensitive exactly as they were", () => {
  for (const url of [
    "https://api.test/x",
    "https://api.test/x?",
    "https://api.test/x?flag&page=2",
    "/relative/path?page=2",
    "",
    "not a url at all",
  ]) {
    expect(redactUrlSecrets(url)).toBe(url)
  }
})

// React Native's built-in URLSearchParams throws "not implemented" on set(),
// so this must work on a relative url and without a URL parser.
test("works on relative urls", () => {
  expect(redactUrlSecrets("/login?password=hunter2&next=%2Fhome")).toBe(
    "/login?password=REDACTED&next=%2Fhome",
  )
})

test("a malformed percent escape in a name does not throw", () => {
  expect(redactUrlSecrets("https://api.test/x?%E0%A4%A=1&token=abc")).toBe(
    "https://api.test/x?%E0%A4%A=1&token=REDACTED",
  )
})

test("takes a custom key list", () => {
  expect(redactUrlSecrets("https://api.test/x?session_id=1&token=2", ["session_id"])).toBe(
    "https://api.test/x?session_id=REDACTED&token=2",
  )
})

test("a password containing '@' is masked whole", () => {
  expect(redactUrlSecrets("https://alice:p@ss@w0rd@api.test/x")).toBe("https://REDACTED@api.test/x")
})

test("a '?' in a later fragment param does not shield the params before it", () => {
  expect(redactUrlSecrets("https://app.test/cb#access_token=abc&next=x?y&token=def")).toBe(
    "https://app.test/cb#access_token=REDACTED&next=x?y&token=REDACTED",
  )
  // A client-side route keeps its path.
  expect(redactUrlSecrets("https://app.test/#/reset?token=abc&step=2")).toBe(
    "https://app.test/#/reset?token=REDACTED&step=2",
  )
})
