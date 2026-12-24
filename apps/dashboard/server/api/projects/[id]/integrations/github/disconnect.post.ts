import { createError, defineEventHandler, getRouterParam } from "h3"
import { eq } from "drizzle-orm"
import { db } from "../../../../../db"
import { githubIntegrations } from "../../../../../db/schema"
import { requireProjectRole } from "../../../../../lib/permissions"

export default defineEventHandler(async (event) => {
  const projectId = getRouterParam(event, "id")
  if (!projectId) throw createError({ statusCode: 400, statusMessage: "missing project id" })
  await requireProjectRole(event, projectId, "owner")
  await db
    .update(githubIntegrations)
    // last_error is cleared so a "suspended by GitHub" tag (see the webhook's
    // suspend/unsuspend handling) cannot bring a row the owner switched off
    // back to life when the suspension is lifted.
    .set({ status: "disconnected", lastError: null, updatedAt: new Date() })
    .where(eq(githubIntegrations.projectId, projectId))
  return { ok: true }
})
