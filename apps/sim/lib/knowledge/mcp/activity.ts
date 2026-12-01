import { db } from '@sim/db'
import { organizationSearchMcpInvocation } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { sql } from 'drizzle-orm'
import { recordMemberActivity } from '@/lib/organizations/member-activity/record'

const logger = createLogger('OrganizationSearchMcpActivity')

export type SearchMcpActivityInput = Pick<
  typeof organizationSearchMcpInvocation.$inferInsert,
  | 'organizationId'
  | 'userId'
  | 'authKind'
  | 'oauthClientId'
  | 'clientName'
  | 'toolName'
  | 'outcome'
  | 'durationMs'
  | 'createdAt'
>

/**
 * Stores content-free metadata from an admitted MCP request, independently of tool success, and
 * counts a person's call that was not rate limited toward their adoption.
 */
export async function recordOrganizationSearchMcpActivity(
  input: SearchMcpActivityInput
): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '2s'`)
      await tx.insert(organizationSearchMcpInvocation).values({
        id: generateId(),
        organizationId: input.organizationId,
        userId: input.userId,
        authKind: input.authKind,
        oauthClientId: input.oauthClientId,
        clientName: input.clientName,
        toolName: input.toolName,
        outcome: input.outcome,
        durationMs: input.durationMs,
        createdAt: input.createdAt,
      })
    })
  } catch (error) {
    logger.warn('Failed to record organization Search MCP activity', {
      error: getErrorMessage(error),
    })
  }
  if (input.userId && input.outcome !== 'rate_limited') {
    await recordMemberActivity({
      userId: input.userId,
      surface: 'search_mcp',
      scope: { kind: 'organization', organizationId: input.organizationId },
    })
  }
}
