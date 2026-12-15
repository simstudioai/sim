import { db } from '@sim/db'
import { member, organization, user } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { renderGleanImportNoticeEmail } from '@/components/emails/render'
import { getEmailSubject } from '@/components/emails/subjects'
import { getBaseUrl } from '@/lib/core/utils/urls'
import type { GleanImportNotice } from '@/lib/glean/import/events'
import { readImport } from '@/lib/glean/import/runs'
import { readSettings } from '@/lib/glean/import/settings'
import { hasEmailService, sendEmail } from '@/lib/messaging/email/mailer'
import { organizationRoutes } from '@/lib/navigation/paths'

/** Whether the person still needs telling: they may have acted since the email was owed. */
async function stillOwed({ kind, ...person }: GleanImportNotice): Promise<boolean> {
  const settings = await readSettings(person.organizationId)
  if (!settings || settings.shutoffAt <= new Date()) return false
  if (kind === 'registration_rejected') return settings.pausedAt !== null
  return settings.pausedAt === null && (await readImport(person))?.firstImportedAt == null
}

export async function sendNotice(notice: GleanImportNotice): Promise<void> {
  if (!hasEmailService() || !(await stillOwed(notice))) return
  const [recipient] = await db
    .select({ email: user.email, organizationName: organization.name })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.organizationId, notice.organizationId), eq(member.userId, notice.userId)))
  const settings = await readSettings(notice.organizationId)
  if (!recipient || !settings) return
  const routes = organizationRoutes(notice.organizationId)
  const result = await sendEmail({
    to: recipient.email,
    subject: getEmailSubject(
      notice.kind === 'reminder' ? 'glean-import-reminder' : 'glean-registration-rejected'
    ),
    html: await renderGleanImportNoticeEmail({
      kind: notice.kind,
      organizationName: recipient.organizationName,
      shutoffAt: settings.shutoffAt,
      link: `${getBaseUrl()}${notice.kind === 'reminder' ? routes.gleanImport : `${routes.gleanImport}?view=setup`}`,
    }),
    emailType: 'transactional',
  })
  if (!result.success) throw new Error('The email was not sent')
}
