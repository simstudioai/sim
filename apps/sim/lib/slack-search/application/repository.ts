import { db } from '@sim/db'
import { credential, slackApp } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getSlackBotCredential } from '@/lib/oauth/credential-service'
import { SLACK_CUSTOM_BOT_PROVIDER_ID } from '@/lib/oauth/types'

export async function loadSlackSearchCredential(credentialId: string, organizationId: string) {
  const [row] = await db
    .select({
      encryptedServiceAccountKey: credential.encryptedServiceAccountKey,
      appKind: slackApp.kind,
    })
    .from(credential)
    .leftJoin(slackApp, eq(slackApp.id, credential.slackAppId))
    .where(
      and(
        eq(credential.id, credentialId),
        eq(credential.organizationId, organizationId),
        eq(credential.type, 'service_account'),
        eq(credential.providerId, SLACK_CUSTOM_BOT_PROVIDER_ID)
      )
    )
    .limit(1)
  if (!row?.encryptedServiceAccountKey)
    throw new OrchestrationError('not_found', 'Organization Slack bot not found')
  const secret = await getSlackBotCredential(credentialId)
  if (!secret?.signingSecret)
    throw new OrchestrationError('validation', 'Reconnect this bot using Slack Search setup')
  return { ...secret, appKind: row.appKind, version: secret.credentialVersion }
}
