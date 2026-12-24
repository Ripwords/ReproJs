/* eslint-disable no-await-in-loop -- requests must run one after another: each asserts on shared DB state */
// apps/dashboard/tests/api/project-access-guards.test.ts
//
// Guards that sit in front of every /api/projects/:id/* route:
//   - a soft-deleted project is gone for everyone (members, admins, invitees,
//     public share links)
//   - malformed project / report ids are a 404, not a Postgres cast error
//   - garbage pagination on the events feed falls back to the defaults
import { randomBytes } from "node:crypto"
import { setup } from "../nuxt-setup"
import { afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import type { PendingInvitationDTO } from "@reprojs/shared"
import { and, eq } from "drizzle-orm"
import { db } from "../../server/db"
import {
  projectInvitations,
  projectMembers,
  projects,
  reportEvents,
  reports,
  sharedMedia,
} from "../../server/db/schema"
import {
  apiFetch,
  createUser,
  seedProject,
  signIn,
  truncateDomain,
  truncateReports,
  truncateSharedMedia,
} from "../helpers"

await setup({ server: true, port: 3000, host: "localhost" })

setDefaultTimeout(60000)

const ORIGIN = "http://localhost:4000"

async function seedReport(projectId: string, title: string): Promise<string> {
  const [row] = await db
    .insert(reports)
    .values({
      projectId,
      title,
      description: "d",
      context: {
        pageUrl: ORIGIN,
        userAgent: "UA",
        viewport: { w: 1000, h: 800 },
        timestamp: new Date().toISOString(),
      },
    })
    .returning({ id: reports.id })
  if (!row) throw new Error("seedReport failed")
  return row.id
}

describe("project access guards", () => {
  beforeAll(async () => {
    await truncateSharedMedia()
    await truncateReports()
    await truncateDomain()
  })
  afterEach(async () => {
    await truncateSharedMedia()
    await truncateReports()
    await truncateDomain()
  })

  test("a soft-deleted project is unreachable for members, admins, invitees and share links", async () => {
    const adminId = await createUser("guard-admin@example.com", "admin")
    const projectId = await seedProject({
      name: "Doomed",
      publicKey: "rp_pk_GUARDDELETED000000000000",
      allowedOrigins: [ORIGIN],
      createdBy: adminId,
    })
    const reportId = await seedReport(projectId, "Still open")

    const devId = await createUser("guard-dev@example.com", "member")
    await db.insert(projectMembers).values({ projectId, userId: devId, role: "developer" })
    await createUser("guard-invitee@example.com", "member")

    const adminCookie = await signIn("guard-admin@example.com")
    const devCookie = await signIn("guard-dev@example.com")
    const inviteeCookie = await signIn("guard-invitee@example.com")

    // Pending invite, sent through the real endpoint.
    const invited = await apiFetch(`/api/projects/${projectId}/invitations`, {
      method: "POST",
      headers: { cookie: adminCookie },
      body: JSON.stringify({ email: "guard-invitee@example.com", role: "viewer" }),
    })
    expect(invited.status).toBe(201)
    const [invite] = await db
      .select({ token: projectInvitations.token })
      .from(projectInvitations)
      .where(eq(projectInvitations.projectId, projectId))
    if (!invite) throw new Error("invite row missing")

    // A live public share link on the project.
    const shareToken = randomBytes(32).toString("base64url")
    await db.insert(sharedMedia).values({
      projectId,
      token: shareToken,
      kind: "video",
      mime: "video/webm",
      storageKey: `shared-media/${crypto.randomUUID()}.webm`,
      sizeBytes: 32,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    // Control: everything works while the project is alive, so the 404s
    // below can only come from the delete.
    const liveList = await apiFetch<{ items: { id: string }[] }>(
      `/api/projects/${projectId}/reports`,
      { headers: { cookie: devCookie } },
    )
    expect(liveList.status).toBe(200)
    expect(liveList.body.items.map((r) => r.id)).toEqual([reportId])
    const liveInvites = await apiFetch<PendingInvitationDTO[]>("/api/invitations", {
      headers: { cookie: inviteeCookie },
    })
    expect(liveInvites.body.map((i) => i.token)).toEqual([invite.token])
    expect((await apiFetch(`/api/shared/${shareToken}`)).status).toBe(200)

    const del = await apiFetch(`/api/projects/${projectId}`, {
      method: "DELETE",
      headers: { cookie: adminCookie },
    })
    expect(del.status).toBe(200)

    // Member: reports list and a triage write are both gone.
    const deadList = await apiFetch(`/api/projects/${projectId}/reports`, {
      headers: { cookie: devCookie },
    })
    expect(deadList.status).toBe(404)
    const deadPatch = await apiFetch(`/api/projects/${projectId}/reports/${reportId}`, {
      method: "PATCH",
      headers: { cookie: devCookie },
      body: JSON.stringify({ status: "resolved" }),
    })
    expect(deadPatch.status).toBe(404)
    const [reportRow] = await db
      .select({ status: reports.status })
      .from(reports)
      .where(eq(reports.id, reportId))
    expect(reportRow?.status).toBe("open")

    // Install admin: no implicit-owner bypass into a deleted project.
    const adminList = await apiFetch(`/api/projects/${projectId}/reports`, {
      headers: { cookie: adminCookie },
    })
    expect(adminList.status).toBe(404)

    // Invitee: the invite is no longer listed and cannot be accepted.
    const deadInvites = await apiFetch<PendingInvitationDTO[]>("/api/invitations", {
      headers: { cookie: inviteeCookie },
    })
    expect(deadInvites.status).toBe(200)
    expect(deadInvites.body).toEqual([])
    const accept = await apiFetch(`/api/invitations/${invite.token}/accept`, {
      method: "POST",
      headers: { cookie: inviteeCookie },
    })
    expect(accept.status).toBe(404)
    const memberRows = await db
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId))
    expect(memberRows.map((m) => m.userId)).toEqual([devId])
    const [inviteAfter] = await db
      .select({ status: projectInvitations.status })
      .from(projectInvitations)
      .where(
        and(
          eq(projectInvitations.projectId, projectId),
          eq(projectInvitations.token, invite.token),
        ),
      )
    expect(inviteAfter?.status).toBe("pending")

    // Public share link dies with the project.
    expect((await apiFetch(`/api/shared/${shareToken}`)).status).toBe(404)

    // The row is soft-deleted, not removed — the 404s above are the guard.
    const [projectRow] = await db
      .select({ deletedAt: projects.deletedAt })
      .from(projects)
      .where(eq(projects.id, projectId))
    expect(projectRow?.deletedAt).toBeInstanceOf(Date)
  })

  test("malformed project and report ids are a 404, not a 500", async () => {
    const adminId = await createUser("guard-admin2@example.com", "admin")
    const projectId = await seedProject({
      name: "Ids",
      publicKey: "rp_pk_GUARDBADIDS000000000000",
      allowedOrigins: [ORIGIN],
      createdBy: adminId,
    })
    const viewerId = await createUser("guard-viewer@example.com", "member")
    await db.insert(projectMembers).values({ projectId, userId: viewerId, role: "viewer" })
    const adminCookie = await signIn("guard-admin2@example.com")
    const viewerCookie = await signIn("guard-viewer@example.com")

    for (const cookie of [viewerCookie, adminCookie]) {
      // Non-UUID project id.
      expect((await apiFetch("/api/projects/abc/reports", { headers: { cookie } })).status).toBe(
        404,
      )
      // Well-formed but unknown project id (admins used to sail through).
      expect(
        (
          await apiFetch(`/api/projects/${crypto.randomUUID()}/reports`, {
            headers: { cookie },
          })
        ).status,
      ).toBe(404)
      // Real project, non-UUID report id — detail, comments and events.
      for (const suffix of ["", "/comments", "/events"]) {
        const res = await apiFetch(`/api/projects/${projectId}/reports/not-a-uuid${suffix}`, {
          headers: { cookie },
        })
        expect(res.status).toBe(404)
      }
    }

    // The valid route still works for the same sessions.
    const ok = await apiFetch(`/api/projects/${projectId}/reports`, {
      headers: { cookie: viewerCookie },
    })
    expect(ok.status).toBe(200)
  })

  test("events feed ignores non-numeric limit/offset instead of dumping every row", async () => {
    const adminId = await createUser("guard-admin3@example.com", "admin")
    const projectId = await seedProject({
      name: "Events",
      publicKey: "rp_pk_GUARDEVENTS000000000000",
      allowedOrigins: [ORIGIN],
      createdBy: adminId,
    })
    const reportId = await seedReport(projectId, "Busy report")
    const base = Date.now() - 60 * 60 * 1000
    await db.insert(reportEvents).values(
      Array.from({ length: 60 }, (_, i) => ({
        reportId,
        projectId,
        actorId: adminId,
        kind: "tag_added" as const,
        payload: { name: `tag-${i}` },
        createdAt: new Date(base + i * 1000),
      })),
    )
    const cookie = await signIn("guard-admin3@example.com")
    const url = `/api/projects/${projectId}/reports/${reportId}/events`
    type Feed = { items: { payload: { name: string } }[]; total: number }

    // "abc" → NaN used to drop LIMIT/OFFSET and return all 60 rows.
    const garbage = await apiFetch<Feed>(`${url}?limit=abc&offset=xyz`, { headers: { cookie } })
    expect(garbage.status).toBe(200)
    expect(garbage.body.total).toBe(60)
    expect(garbage.body.items).toHaveLength(50)
    expect(garbage.body.items[0]?.payload.name).toBe("tag-59")

    // Fractions are truncated, and real paging still works (newest first).
    const paged = await apiFetch<Feed>(`${url}?limit=2.9&offset=1.5`, { headers: { cookie } })
    expect(paged.status).toBe(200)
    expect(paged.body.items.map((e) => e.payload.name)).toEqual(["tag-58", "tag-57"])

    // Out-of-range values are clamped rather than trusted.
    const clamped = await apiFetch<Feed>(`${url}?limit=100000&offset=-5`, { headers: { cookie } })
    expect(clamped.body.items).toHaveLength(60)
    expect(
      (await apiFetch<Feed>(`${url}?limit=Infinity`, { headers: { cookie } })).body.items,
    ).toHaveLength(50)
  })
})
