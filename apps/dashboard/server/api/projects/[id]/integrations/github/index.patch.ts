import { createError, defineEventHandler, getRouterParam, readValidatedBody } from "h3"
import { and, eq, isNotNull, sql } from "drizzle-orm"
import { UpdateGithubConfigInput } from "@reprojs/shared"
import { db } from "../../../../../db"
import { githubIntegrations, reports } from "../../../../../db/schema"
import { requireProjectRole } from "../../../../../lib/permissions"

export default defineEventHandler(async (event) => {
  const projectId = getRouterParam(event, "id")
  if (!projectId) throw createError({ statusCode: 400, statusMessage: "missing project id" })
  await requireProjectRole(event, projectId, "owner")
  const body = await readValidatedBody(event, (b) => UpdateGithubConfigInput.parse(b))

  const [existing] = await db
    .select()
    .from(githubIntegrations)
    .where(eq(githubIntegrations.projectId, projectId))
    .limit(1)
  if (!existing) {
    throw createError({ statusCode: 404, statusMessage: "GitHub integration not installed" })
  }

  // Reports store only an issue NUMBER. Pointing the project at another
  // repository would silently re-point every linked report at the
  // same-numbered issue over there, and the next sync would overwrite an
  // unrelated issue. Refuse while any report is still linked. (The settings
  // form always sends the repo, so only a real change counts.)
  const nextOwner = body.repoOwner ?? existing.repoOwner
  const nextName = body.repoName ?? existing.repoName
  const hadRepo = existing.repoOwner !== "" && existing.repoName !== ""
  const repoChanged =
    nextOwner.toLowerCase() !== existing.repoOwner.toLowerCase() ||
    nextName.toLowerCase() !== existing.repoName.toLowerCase()
  if (hadRepo && repoChanged) {
    const [linked] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(reports)
      .where(and(eq(reports.projectId, projectId), isNotNull(reports.githubIssueNumber)))
    const count = linked?.count ?? 0
    if (count > 0) {
      throw createError({
        statusCode: 409,
        statusMessage: `Cannot change the repository: ${count} report(s) are linked to issues in ${existing.repoOwner}/${existing.repoName}. Unlink them first.`,
      })
    }
  }

  await db
    .update(githubIntegrations)
    .set({
      ...(body.repoOwner !== undefined ? { repoOwner: body.repoOwner } : {}),
      ...(body.repoName !== undefined ? { repoName: body.repoName } : {}),
      ...(body.defaultLabels !== undefined ? { defaultLabels: body.defaultLabels } : {}),
      ...(body.defaultAssignees !== undefined ? { defaultAssignees: body.defaultAssignees } : {}),
      ...(body.pushOnEdit !== undefined ? { pushOnEdit: body.pushOnEdit } : {}),
      ...(body.autoCreateOnIntake !== undefined
        ? { autoCreateOnIntake: body.autoCreateOnIntake }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(githubIntegrations.projectId, projectId))

  return { ok: true }
})
