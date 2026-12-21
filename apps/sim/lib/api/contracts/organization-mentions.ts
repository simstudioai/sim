import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

/** The longest search the organization `@` menu sends. */
export const ORGANIZATION_MENTION_QUERY_MAX_LENGTH = 200

const mentionOwnerShape = {
  id: z.string(),
  name: z.string(),
  workspaceId: z.string(),
  workspaceName: z.string(),
}

/**
 * One thing the organization Assistant's `@` menu can attach: only what the menu shows and what
 * attaching it carries. A folder says which family it holds, since the families share one table.
 */
const organizationMentionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.enum(['workflow', 'table', 'file', 'filefolder', 'knowledgebase', 'task']),
    ...mentionOwnerShape,
  }),
  z.object({
    type: z.literal('folder'),
    folderType: z.enum(['workflow', 'table', 'knowledge_base']),
    ...mentionOwnerShape,
  }),
])

export type OrganizationMention = z.output<typeof organizationMentionSchema>

const organizationMentionSearchSchema = z.object({
  /** Each family's best matches: names starting with the query first, then the most recent. */
  items: z.array(organizationMentionSchema),
  /**
   * The integrations every one of those workspaces' permission groups allows, `null` when none
   * restricts them. The menu lists an integration only when all of them allow it.
   */
  allowedIntegrations: z.array(z.string()).nullable(),
})

export type OrganizationMentionSearch = z.output<typeof organizationMentionSearchSchema>

/** Searches what the caller can attach across the organization's workspaces they can open. */
export const searchOrganizationMentionsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/mentions',
  params: z.object({ id: organizationIdSchema }),
  query: z.object({
    q: z.string().trim().max(ORGANIZATION_MENTION_QUERY_MAX_LENGTH).default(''),
  }),
  response: { mode: 'json', schema: organizationMentionSearchSchema },
})
