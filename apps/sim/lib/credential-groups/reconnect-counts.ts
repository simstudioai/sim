import { db } from '@sim/db'
import { credential, credentialGroupEnrollment } from '@sim/db/schema'
import { and, count, eq, inArray, isNull, sql } from 'drizzle-orm'

/**
 * How many people's connections in a credential group need a reconnect, keyed by the integration
 * they belong to: the account option for OAuth grants, the MCP server for MCP connections.
 */
export async function countNeedsReconnectByIntegration(
  credentialGroupId: string
): Promise<Record<string, number>> {
  const integrationId = sql<
    string | null
  >`coalesce(${credential.credentialGroupOptionId}, ${credential.mcpServerId})`
  const rows = await db
    .select({ integrationId, broken: count(credential.id) })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .where(
      and(
        eq(credentialGroupEnrollment.credentialGroupId, credentialGroupId),
        inArray(credential.type, ['managed_oauth', 'managed_mcp']),
        eq(credential.managedOauthStatus, 'needs_reauth'),
        isNull(credential.revokedAt)
      )
    )
    .groupBy(integrationId)
  return Object.fromEntries(
    rows.flatMap((row) => (row.integrationId ? [[row.integrationId, row.broken]] : []))
  )
}
