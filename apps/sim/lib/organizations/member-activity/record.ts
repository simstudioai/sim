import { db } from '@sim/db'
import { member, organizationMemberActivityDaily, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sql } from 'drizzle-orm'
import type { ResourceScope } from '@/lib/core/resource-scope'

const logger = createLogger('OrganizationMemberActivity')

/** Where a member used Sim: the organization Assistant, an agent chat, the Search page, the Search MCP server, the Slack app, or a workflow they ran themselves. */
export type MemberActivitySurface = (typeof organizationMemberActivityDaily.$inferSelect)['surface']

/**
 * Counts one use of a surface by a person, on today's UTC day, for the organization that owns the
 * scope: the organization itself, or the workspace's. A person who is not a member of that
 * organization, or a workspace without one, records nothing. Content-free, best effort and never
 * throws, so callers need no error handling and may fire it without awaiting.
 */
export async function recordMemberActivity(input: {
  userId: string
  surface: MemberActivitySurface
  scope: ResourceScope
}): Promise<void> {
  const organizationId =
    input.scope.kind === 'organization'
      ? sql`${input.scope.organizationId}`
      : sql`(SELECT ${workspace.organizationId} FROM ${workspace} WHERE ${workspace.id} = ${input.scope.workspaceId})`
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '2s'`)
      await tx.execute(sql`
        INSERT INTO ${organizationMemberActivityDaily}
          (organization_id, user_id, day, surface, event_count, first_at, last_at)
        SELECT ${member.organizationId}, ${member.userId}, (now() AT TIME ZONE 'UTC')::date,
          ${input.surface}, 1, now(), now()
        FROM ${member}
        WHERE ${member.userId} = ${input.userId} AND ${member.organizationId} = ${organizationId}
        ON CONFLICT (organization_id, day, surface, user_id) DO UPDATE SET
          event_count = ${organizationMemberActivityDaily}.event_count + 1,
          first_at = LEAST(${organizationMemberActivityDaily}.first_at, EXCLUDED.first_at),
          last_at = GREATEST(${organizationMemberActivityDaily}.last_at, EXCLUDED.last_at)`)
    })
  } catch (error) {
    logger.warn('Failed to record organization member activity', {
      surface: input.surface,
      error: getErrorMessage(error),
    })
  }
}
