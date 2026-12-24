import { createError, defineEventHandler, readValidatedBody } from "h3"
import { eq } from "drizzle-orm"
import { UpdateAppSettingsInput } from "@reprojs/shared"
import { db } from "../../db"
import { appSettings } from "../../db/schema"
import { isEmailDomainOnAllowlist } from "../../lib/email-domain"
import { requireInstallAdmin } from "../../lib/permissions"

export default defineEventHandler(async (event) => {
  const session = await requireInstallAdmin(event)
  const body = await readValidatedBody(event, (b: unknown) => UpdateAppSettingsInput.parse(b))

  // Sign-in enforces this allowlist for everyone, admins included. Saving a
  // list without the acting admin's own domain would lock them (and possibly
  // every admin) out with nobody left to undo it.
  if (
    body.allowedEmailDomains &&
    !isEmailDomainOnAllowlist(session.email, body.allowedEmailDomains)
  ) {
    throw createError({
      statusCode: 400,
      statusMessage:
        "The allowed domains must include your own email domain, or you would be locked out",
    })
  }

  const [updated] = await db
    .update(appSettings)
    .set({ ...body, updatedAt: new Date() })
    .where(eq(appSettings.id, 1))
    .returning()
  if (!updated) {
    throw createError({ statusCode: 500, statusMessage: "Insert failed" })
  }

  return {
    signupGated: updated.signupGated,
    allowedEmailDomains: updated.allowedEmailDomains,
    updatedAt: updated.updatedAt.toISOString(),
  }
})
