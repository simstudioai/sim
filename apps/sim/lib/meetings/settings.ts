import { db } from '@sim/db'
import { organization } from '@sim/db/schema'
import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  type CallNotice,
  callNoticeSchema,
  type UpdateMeetingSettingsBody,
} from '@/lib/api/contracts/meeting-settings'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/** The settings as stored, where a key never saved takes its default. */
const storedSettingsSchema = z.object({
  transcriptSharing: z.boolean().default(true),
  callNotice: callNoticeSchema.optional(),
  consentReminder: z.boolean().optional(),
  transcriptRefinement: z.boolean().default(true),
})

/**
 * A setting that does not fit its schema throws, so a bad one never widens who can read.
 *
 * A Sim from before `callNotice`, still serving during a deploy or rolled back to, saves only
 * `consentReminder`. Where the two disagree, that save came last, so `consentReminder` wins: an
 * admin who turned the reminder off there is not reminded, and one who turned it on is.
 */
export function parseMeetingSettings(stored: unknown) {
  const { callNotice, consentReminder, ...settings } = storedSettingsSchema.parse(stored ?? {})
  const saidBefore: CallNotice = consentReminder === false ? 'off' : 'remind'
  const agrees = consentReminder === undefined || (callNotice !== 'off') === consentReminder
  return { ...settings, callNotice: callNotice && agrees ? callNotice : saidBefore }
}

export type MeetingSettingsRead = ReturnType<typeof parseMeetingSettings>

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
  const { consentReminder, ...rest } = patch
  // A page opened before `callNotice` sends only `consentReminder`.
  const callNotice: CallNotice | undefined =
    rest.callNotice ??
    (consentReminder === undefined ? undefined : consentReminder ? 'remind' : 'off')
  // A Sim from before `callNotice`, still serving during a deploy or after a rollback, reads only
  // `consentReminder`, so both are saved.
  const saved =
    callNotice === undefined ? rest : { ...rest, callNotice, consentReminder: callNotice !== 'off' }
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(organization)
      .set({
        meetingSettings: sql`coalesce(${organization.meetingSettings}, '{}'::jsonb) || ${JSON.stringify(saved)}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(organization.id, organizationId))
      .returning({ name: organization.name, settings: organization.meetingSettings })
    const { name, settings } = requireOrganization(row)
    return { organizationName: name, settings: parseMeetingSettings(settings) }
  })
}
