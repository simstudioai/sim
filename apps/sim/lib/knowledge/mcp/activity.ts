import { db } from '@sim/db'
import { organizationSearchMcpInvocation } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { type SQL, sql } from 'drizzle-orm'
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

/** A rate-limited call was refused before it ran, so it is never a member's use of Search MCP. */
const UNCOUNTED_OUTCOME = 'rate_limited' satisfies SearchMcpActivityInput['outcome']

/**
 * The SQL condition that an invocation row's `outcome` counts as a member's use: the same rule the
 * live recorder applies, for every read and backfill of the invocation log.
 */
export function countedSearchMcpCall(outcome: SQL): SQL {
  return sql`${outcome} <> ${UNCOUNTED_OUTCOME}`
}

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
  if (input.userId && input.outcome !== UNCOUNTED_OUTCOME) {
    recordMemberActivity({
      userId: input.userId,
      surface: 'search_mcp',
      scope: { kind: 'organization', organizationId: input.organizationId },
    })
  }
}
