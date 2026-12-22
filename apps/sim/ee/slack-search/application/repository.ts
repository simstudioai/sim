import { db } from '@sim/db'
import { slackSearchInstallation } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'

export type SlackSearchInstallation = typeof slackSearchInstallation.$inferSelect

export async function recordSlackSearchOutcome(
  installation: SlackSearchInstallation,
  outcome: string
) {
  await db
    .update(slackSearchInstallation)
    .set({ lastOutcome: outcome, lastEventAt: new Date() })
    .where(
      and(
        eq(slackSearchInstallation.id, installation.id),
        eq(slackSearchInstallation.revision, installation.revision)
      )
    )
}
