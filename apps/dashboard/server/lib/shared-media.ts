import { and, eq, isNull } from "drizzle-orm"
import { db } from "../db"
import { projects, sharedMedia } from "../db/schema"

/**
 * Look up a shared_media row by token, treating unknown, expired, and
 * revoked tokens — and tokens of a soft-deleted project — identically (all
 * return null). Callers MUST surface a uniform 404 for every null case — the
 * public share routes must not leak which state a given token is in.
 */
export async function findLiveSharedMedia(
  token: string,
): Promise<typeof sharedMedia.$inferSelect | null> {
  if (!token || token.length > 128) return null
  const [found] = await db
    .select({ row: sharedMedia })
    .from(sharedMedia)
    .innerJoin(projects, eq(projects.id, sharedMedia.projectId))
    .where(and(eq(sharedMedia.token, token), isNull(projects.deletedAt)))
    .limit(1)
  if (!found) return null
  const row = found.row
  if (row.revokedAt) return null
  if (row.expiresAt.getTime() < Date.now()) return null
  return row
}
