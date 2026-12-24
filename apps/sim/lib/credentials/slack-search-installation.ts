import { db } from '@sim/db'
import { slackSearchInstallation } from '@sim/db/schema'
import { eq } from 'drizzle-orm'

/** The Slack search installation bound to a custom bot credential, or null when the bot has none. */
export async function findSlackSearchInstallation(credentialId: string) {
  const [row] = await db
    .select()
    .from(slackSearchInstallation)
    .where(eq(slackSearchInstallation.credentialId, credentialId))
    .limit(1)
  return row ?? null
}
