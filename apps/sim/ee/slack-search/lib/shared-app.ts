import { db } from '@sim/db'
import { slackSearchInstallation } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { readSharedSlackSearchApp } from '@/lib/slack-search/shared-app'

/** Canonical lookup inside an authorized organization operation. */
export async function findSharedSlackSearchInstallation(organizationId: string) {
  const app = await readSharedSlackSearchApp(organizationId)
  if (!app) return null
  const installations = await db
    .select()
    .from(slackSearchInstallation)
    .where(
      and(
        eq(slackSearchInstallation.organizationId, organizationId),
        eq(slackSearchInstallation.slackAppId, app.id),
        eq(slackSearchInstallation.enabled, true)
      )
    )
    .limit(2)
  if (installations.length > 1)
    throw new OrchestrationError('conflict', 'Select a single Slack workspace for Search')
  return installations[0] ? { ...installations[0], appRevision: app.revision } : null
}
