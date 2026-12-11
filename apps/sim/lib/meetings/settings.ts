import { db } from '@sim/db'
import { organization } from '@sim/db/schema'
import { eq, sql } from 'drizzle-orm'
import {
  meetingSettingsSchema,
  type UpdateMeetingSettingsBody,
} from '@/lib/api/contracts/meeting-settings'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/** A setting that does not fit its schema throws, so a bad one never widens who can read. */
export function parseMeetingSettings(stored: unknown) {
  return meetingSettingsSchema.parse(stored ?? {})
}

function requireOrganization<T>(row: T | undefined): T {
  if (!row) throw new OrchestrationError('not_found', 'Organization not found')
  return row
}

export async function loadMeetingSettings(organizationId: string) {
  const [row] = await db
    .select({ settings: organization.meetingSettings })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  return parseMeetingSettings(requireOrganization(row).settings)
}

/**
 * Merged by the database, so that two people saving different settings at once both succeed. Saved
 * only if what comes of it can be read.
 */
export async function updateMeetingSettings(
  organizationId: string,
  patch: UpdateMeetingSettingsBody
) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(organization)
      .set({
        meetingSettings: sql`coalesce(${organization.meetingSettings}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(organization.id, organizationId))
      .returning({ name: organization.name, settings: organization.meetingSettings })
    const { name, settings } = requireOrganization(row)
    return { organizationName: name, settings: parseMeetingSettings(settings) }
  })
}
