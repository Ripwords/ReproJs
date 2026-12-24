import { createError, defineEventHandler, getQuery, getRouterParam } from "h3"
import { and, count, desc, eq } from "drizzle-orm"
import type { ReportEventDTO } from "@reprojs/shared"
import { db } from "../../../../../../db"
import { reportEvents, reports } from "../../../../../../db/schema"
import { user as userTable } from "../../../../../../db/schema/auth-schema"
import { userIdentities } from "../../../../../../db/schema/user-identities"
import { requireProjectRole } from "../../../../../../lib/permissions"

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id")
  const reportId = getRouterParam(event, "reportId")
  if (!id || !reportId) throw createError({ statusCode: 400, statusMessage: "missing params" })
  await requireProjectRole(event, id, "viewer")

  // Confirm the report belongs to this project before returning anything.
  const [owned] = await db
    .select({ id: reports.id })
    .from(reports)
    .where(and(eq(reports.id, reportId), eq(reports.projectId, id)))
    .limit(1)
  if (!owned) throw createError({ statusCode: 404, statusMessage: "Report not found" })

  const q = getQuery(event)
  // Number("abc") is NaN, and NaN survives Math.min/max — Drizzle then drops
  // the LIMIT/OFFSET clause entirely. Fall back to the defaults instead.
  const rawLimit = Number(q.limit ?? 50)
  const rawOffset = Number(q.offset ?? 0)
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.trunc(rawLimit))) : 50
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0

  const [countResult, rows] = await Promise.all([
    db.select({ total: count() }).from(reportEvents).where(eq(reportEvents.reportId, reportId)),
    db
      .select({
        id: reportEvents.id,
        createdAt: reportEvents.createdAt,
        kind: reportEvents.kind,
        payload: reportEvents.payload,
        actorId: reportEvents.actorId,
        actorName: userTable.name,
        actorEmail: userTable.email,
        actorGithubLogin: userIdentities.externalHandle,
        actorGithubAvatar: userIdentities.externalAvatarUrl,
      })
      .from(reportEvents)
      .leftJoin(userTable, eq(userTable.id, reportEvents.actorId))
      .leftJoin(
        userIdentities,
        and(eq(userIdentities.userId, reportEvents.actorId), eq(userIdentities.provider, "github")),
      )
      .where(eq(reportEvents.reportId, reportId))
      .orderBy(desc(reportEvents.createdAt))
      .limit(limit)
      .offset(offset),
  ])
  const total = countResult[0]?.total ?? 0

  const items: ReportEventDTO[] = rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    kind: r.kind,
    payload: (r.payload ?? {}) as Record<string, unknown>,
    actor: r.actorId
      ? {
          id: r.actorId,
          name: r.actorName ?? null,
          email: r.actorEmail ?? null,
          githubLogin: r.actorGithubLogin ?? null,
          githubAvatarUrl: r.actorGithubAvatar ?? null,
        }
      : null,
  }))

  return { items, total }
})
