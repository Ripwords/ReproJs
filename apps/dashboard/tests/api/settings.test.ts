import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test"
import type { AppSettingsDTO } from "@reprojs/shared"
import { apiFetch, createUser, signIn, truncateDomain } from "../helpers"

setDefaultTimeout(30000)

describe("settings API", () => {
  afterEach(async () => {
    await truncateDomain()
  })

  test("GET /api/settings requires admin", async () => {
    await createUser("member@example.com", "member")
    const cookie = await signIn("member@example.com")
    const { status } = await apiFetch("/api/settings", { headers: { cookie } })
    expect(status).toBe(403)
  })

  test("admin can get settings", async () => {
    await createUser("admin@example.com", "admin")
    const cookie = await signIn("admin@example.com")

    const { status, body } = await apiFetch<AppSettingsDTO>("/api/settings", {
      headers: { cookie },
    })
    expect(status).toBe(200)
    expect((body as AppSettingsDTO).signupGated).toBe(false)
    expect((body as AppSettingsDTO).allowedEmailDomains).toEqual([])
  })

  test("admin can update settings", async () => {
    await createUser("admin@example.com", "admin")
    const cookie = await signIn("admin@example.com")

    const { status, body } = await apiFetch<AppSettingsDTO>("/api/settings", {
      method: "PATCH",
      headers: { cookie },
      body: JSON.stringify({
        signupGated: true,
        allowedEmailDomains: ["example.com", "acme.co.uk"],
      }),
    })
    expect(status).toBe(200)
    expect((body as AppSettingsDTO).signupGated).toBe(true)
    expect((body as AppSettingsDTO).allowedEmailDomains).toEqual(["example.com", "acme.co.uk"])
  })

  test("admin cannot save an allowlist that excludes their own domain (self lock-out)", async () => {
    await createUser("admin@example.com", "admin")
    const cookie = await signIn("admin@example.com")
    const patch = (payload: Record<string, unknown>) =>
      apiFetch<AppSettingsDTO & { statusMessage?: string }>("/api/settings", {
        method: "PATCH",
        headers: { cookie },
        body: JSON.stringify(payload),
      })

    // Start from a valid restricted list.
    const first = await patch({ allowedEmailDomains: ["example.com"] })
    expect(first.status).toBe(200)

    // Swapping to a list without example.com would lock this admin out.
    const locked = await patch({ signupGated: true, allowedEmailDomains: ["acme.com"] })
    expect(locked.status).toBe(400)
    expect(locked.body.statusMessage).toMatch(/your own email domain/i)

    // The rejected request changed nothing — not even the unrelated flag.
    const after = await apiFetch<AppSettingsDTO>("/api/settings", { headers: { cookie } })
    expect(after.body.allowedEmailDomains).toEqual(["example.com"])
    expect(after.body.signupGated).toBe(false)

    // Domain matching is case-insensitive on input, adding more domains is
    // fine, and an empty list (no restriction) is always allowed.
    const widened = await patch({ allowedEmailDomains: ["acme.com", "EXAMPLE.com"] })
    expect(widened.status).toBe(200)
    expect(widened.body.allowedEmailDomains).toEqual(["acme.com", "example.com"])
    const cleared = await patch({ allowedEmailDomains: [] })
    expect(cleared.status).toBe(200)
    expect(cleared.body.allowedEmailDomains).toEqual([])

    // The admin can still sign in afterwards.
    expect(await signIn("admin@example.com")).toContain("=")
  })

  test("rejects invalid domain format", async () => {
    await createUser("admin@example.com", "admin")
    const cookie = await signIn("admin@example.com")

    const { status } = await apiFetch("/api/settings", {
      method: "PATCH",
      headers: { cookie },
      body: JSON.stringify({ allowedEmailDomains: ["not a domain"] }),
    })
    expect(status).toBeGreaterThanOrEqual(400)
    expect(status).toBeLessThan(500)
  })
})
