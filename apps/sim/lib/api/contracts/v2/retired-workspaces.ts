import { z } from 'zod'
import { noInputSchema, nonEmptyIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { v2OrganizationParamsSchema } from '@/lib/api/contracts/v2/organizations'
import {
  v2CursorListResponse,
  v2DataResponse,
  v2PaginationFields,
  v2SortFields,
  v2TimestampSchema,
} from '@/lib/api/contracts/v2/shared'

/**
 * What a retired workspace holds, by kind. Schedules and deployments belong to its workflows and
 * share their fate; the other kinds are items of their own.
 */
export const RETIRED_WORKSPACE_REPORT_KINDS = [
  'workflow',
  'schedule',
  'deployment',
  'knowledge_base',
  'table',
  'file',
] as const
export type RetiredWorkspaceReportKind = (typeof RETIRED_WORKSPACE_REPORT_KINDS)[number]

/** The kinds an administrator can move out of a retired workspace on their own. */
export const MOVABLE_RETIRED_ITEM_KINDS = [
  'workflow',
  'knowledge_base',
  'table',
  'file',
] as const satisfies readonly RetiredWorkspaceReportKind[]
export type MovableRetiredItemKind = (typeof MOVABLE_RETIRED_ITEM_KINDS)[number]

/** Items one move request may name. */
export const MAX_RETIRED_ITEMS_PER_MOVE = 100

/** `pending` until someone moves the item out (`moved`) or it is deleted (`deleted`). */
const RETIRED_WORKSPACE_ITEM_STATUSES = ['pending', 'moved', 'deleted'] as const
export type RetiredWorkspaceItemStatus = (typeof RETIRED_WORKSPACE_ITEM_STATUSES)[number]

/**
 * `used` with `lastUsedAt`. `never_used` only for a workflow or schedule with no run counted or
 * logged. `not_tracked` when Sim cannot tell: it does not record use of this kind, or has no record
 * of this item being used, which recording can miss.
 */
const RETIRED_WORKSPACE_ITEM_USAGES = ['used', 'never_used', 'not_tracked'] as const

const v2RetiredWorkspaceParamsSchema = v2OrganizationParamsSchema
  .extend({
    workspaceId: nonEmptyIdSchema.max(255).describe('Identifier of the retired workspace.'),
  })
  .strict()

const statusCountsSchema = z.object({
  pending: z.number().int().nonnegative().describe('Still in the workspace.'),
  moved: z.number().int().nonnegative().describe('Moved to another workspace.'),
  deleted: z.number().int().nonnegative().describe('Deleted.'),
})

export const v2RetiredWorkspaceCountsSchema = z
  .object({
    workflow: statusCountsSchema.describe('Workflows.'),
    schedule: statusCountsSchema.describe('Schedules of deployed workflows.'),
    deployment: statusCountsSchema.describe(
      'API deployments, chats, webhook triggers and workflow MCP servers.'
    ),
    knowledge_base: statusCountsSchema.describe('Knowledge bases.'),
    table: statusCountsSchema.describe('Tables.'),
    file: statusCountsSchema.describe('Files.'),
  })
  .describe('How many items of each kind there are, by status.')
export type RetiredWorkspaceCounts = z.output<typeof v2RetiredWorkspaceCountsSchema>

const v2RetiredWorkspaceReportSchema = z
  .object({
    workspaceId: z.string().describe('Identifier of the retired workspace.'),
    name: z.string().describe('Workspace name.'),
    memberUserId: z
      .string()
      .nullable()
      .describe('User identifier of the member it belongs to, or null if unknown.'),
    retiredAt: v2TimestampSchema.describe(
      'When the member left or became Search-only and the workspace was retired.'
    ),
    deletesAt: v2TimestampSchema
      .nullable()
      .describe(
        'When the workspace and everything still in it are due to be deleted. An Admin can delete or transfer it sooner, and it is restored if the member rejoins. Null while its member is in the organization: a Search-only member gets it back with Platform access, and one who rejoined with Platform access gets it back shortly.'
      ),
    deletedAt: v2TimestampSchema
      .nullable()
      .describe(
        'When the workspace was deleted, or null while it can still be transferred. When it is set and every count is zero, there is no record of what the workspace held.'
      ),
    counts: v2RetiredWorkspaceCountsSchema,
  })
  .meta({
    id: 'V2RetiredWorkspaceReport',
    title: 'Retired workspace report',
    description:
      'What a departed member’s retired workspace held and what became of it, counted by kind.',
  })

const itemBase = {
  id: z.string().describe('Item identifier.'),
  name: z.string().describe('Item name.'),
  status: z
    .enum(RETIRED_WORKSPACE_ITEM_STATUSES)
    .describe(
      '`pending` while the item is still in the retired workspace, `moved` once it was moved to another workspace, `deleted` once it was deleted.'
    ),
  movedTo: z
    .object({
      workspaceId: z.string().describe('Workspace the item was moved to.'),
      name: z.string().describe('Name of that workspace.'),
    })
    .nullable()
    .describe(
      'Where a moved item went; null otherwise, and once that workspace is gone or no longer in the organization.'
    ),
  createdAt: v2TimestampSchema.describe('When the item was created.'),
  lastUsedAt: v2TimestampSchema.nullable().describe('When the item was last used, if recorded.'),
  usage: z
    .enum(RETIRED_WORKSPACE_ITEM_USAGES)
    .describe(
      '`used` when `lastUsedAt` is set. `never_used` when a workflow has no run counted or in its logs; only workflows and schedules return it. `not_tracked` otherwise: use of this kind is not recorded, or no use of this item was, which does not prove there was none.'
    ),
  deletesAt: v2TimestampSchema
    .nullable()
    .describe(
      'When a pending item is due to be deleted with the workspace; null once it was moved or deleted, and while the workspace has no deletion date.'
    ),
}

const workflowItemSchema = z.object({
  kind: z.literal('workflow').describe('Kind of item.'),
  ...itemBase,
  isDeployed: z.boolean().describe('Whether the workflow has an active deployment.'),
  deployedAt: v2TimestampSchema.nullable().describe('When it was last deployed.'),
  runCount: z.number().int().nonnegative().describe('How many times it has run.'),
})

const scheduleItemSchema = z.object({
  kind: z.literal('schedule').describe('Kind of item.'),
  ...itemBase,
  workflowId: z.string().describe('Workflow the schedule runs.'),
  cronExpression: z.string().nullable().describe('Cron expression, if any.'),
  timezone: z.string().describe('Timezone the cron expression is read in.'),
  scheduleStatus: z
    .enum(['active', 'disabled', 'completed'])
    .describe('Whether the schedule would run if the workspace were active.'),
  nextRunAt: v2TimestampSchema.nullable().describe('Next run it would have, if any.'),
})

const deploymentItemSchema = z.object({
  kind: z.literal('deployment').describe('Kind of item.'),
  ...itemBase,
  deploymentType: z
    .enum(['api', 'chat', 'webhook', 'mcp_server'])
    .describe('An API deployment, a chat, a webhook trigger, or a workflow MCP server.'),
  workflowId: z
    .string()
    .nullable()
    .describe('Workflow it serves; null for a workflow MCP server, which serves several.'),
  identifier: z
    .string()
    .nullable()
    .describe('The chat’s address or the webhook’s provider; null for the other types.'),
  isPublic: z.boolean().describe('Whether it is open to callers without a Sim API key or sign-in.'),
  isActive: z
    .boolean()
    .describe(
      'Whether it would answer if the workspace were active; false for a webhook or chat that is turned off, and for a chat whose workflow is not deployed.'
    ),
})

const knowledgeBaseItemSchema = z.object({
  kind: z.literal('knowledge_base').describe('Kind of item.'),
  ...itemBase,
  documentCount: z.number().int().nonnegative().describe('Documents in it.'),
  tokenCount: z.number().int().nonnegative().describe('Tokens across its documents.'),
})

const tableItemSchema = z.object({
  kind: z.literal('table').describe('Kind of item.'),
  ...itemBase,
  rowCount: z.number().int().nonnegative().describe('Rows in it.'),
  startsWorkflows: z
    .boolean()
    .describe(
      'Whether changes to its rows start a deployed workflow of the retired workspace once it is active again. Moving the table ends that: the workflow stays behind.'
    ),
})

const fileItemSchema = z.object({
  kind: z.literal('file').describe('Kind of item.'),
  ...itemBase,
  sizeBytes: z.number().nonnegative().nullable().describe('Size in bytes, if recorded.'),
  contentType: z.string().describe('MIME type.'),
})

export const v2RetiredWorkspaceItemSchema = z
  .discriminatedUnion('kind', [
    workflowItemSchema,
    scheduleItemSchema,
    deploymentItemSchema,
    knowledgeBaseItemSchema,
    tableItemSchema,
    fileItemSchema,
  ])
  .meta({
    id: 'V2RetiredWorkspaceItem',
    title: 'Retired workspace item',
    description:
      'One item a retired workspace holds, with whether it was used and what became of it.',
  })
export type RetiredWorkspaceItem = z.output<typeof v2RetiredWorkspaceItemSchema>

const v2RetiredWorkspaceItemsQuerySchema = z
  .object({
    kind: z
      .enum(RETIRED_WORKSPACE_REPORT_KINDS)
      .describe(
        `Kind of item to list: ${RETIRED_WORKSPACE_REPORT_KINDS.map((kind) => `\`${kind}\``).join(', ')}.`
      ),
    ...v2SortFields(['name'] as const, { sortBy: 'name', sortOrder: 'asc' }),
    ...v2PaginationFields({ description: 'Maximum items to return per page.' }),
  })
  .strict()

export const v2GetRetiredWorkspaceReportContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/report',
  params: v2RetiredWorkspaceParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2RetiredWorkspaceReportSchema) },
})

export const v2ListRetiredWorkspaceItemsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/report/items',
  params: v2RetiredWorkspaceParamsSchema,
  query: v2RetiredWorkspaceItemsQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2RetiredWorkspaceItemSchema) },
})

const movableKindSchema = z.enum(MOVABLE_RETIRED_ITEM_KINDS)

export const v2MoveRetiredWorkspaceItemsBodySchema = z
  .object({
    targetWorkspaceId: nonEmptyIdSchema
      .max(255)
      .describe(
        'Workspace to move the items to: an active workspace of the same organization, shared or a member’s own.'
      ),
    items: z
      .array(
        z
          .object({
            kind: movableKindSchema.describe(
              'Kind of item. A workflow with a run in progress is refused until it ends. One that moves arrives undeployed with its version history: its schedules, webhooks, chats, MCP tools and public API stop, and its paused runs are cancelled. Its past runs’ logs follow over the next minutes; files from those runs stay behind. Public links to a moved file stop working, and workflows left behind no longer start when a moved table changes.'
            ),
            id: nonEmptyIdSchema.max(255).describe('Item identifier.'),
          })
          .strict()
      )
      .min(1, 'items must name at least one item')
      .max(
        MAX_RETIRED_ITEMS_PER_MOVE,
        `items cannot name more than ${MAX_RETIRED_ITEMS_PER_MOVE} items`
      )
      .refine(
        (items) => new Set(items.map((item) => `${item.kind}:${item.id}`)).size === items.length,
        'items cannot name the same item twice'
      )
      .describe(
        'Items to move together. Either all of them move or none does. Include everything a moved item uses that is still in the retired workspace: the files a file displays, the workflows a table’s columns run, and the workflows, tables, knowledge bases and files a workflow names. A workflow’s secrets must exist in the destination. Links in text, files named only by a page’s own script, and identifiers inside code, prompts, variables or older versions are not checked.'
      ),
    clearCredentials: z
      .boolean()
      .default(false)
      .describe(
        'Move items whose only missing dependencies are accounts connected in the retired workspace, with those references cleared so the destination can connect its own. The response lists what was cleared. Without it, such items are refused. A workflow’s versions older than its live one may still name a cleared account, which Sim refuses to use outside the workspace it belongs to.'
      ),
  })
  .strict()

export const v2MovedRetiredWorkspaceItemsSchema = z
  .object({
    workspaceId: z.string().describe('Identifier of the retired workspace.'),
    targetWorkspaceId: z.string().describe('Workspace the items are in now.'),
    items: z
      .array(
        z.object({
          kind: movableKindSchema.describe('Kind of item.'),
          id: z.string().describe('Item identifier, unchanged by the move.'),
          name: z
            .string()
            .describe(
              'Name in the destination, which has a number added when the name was already taken there.'
            ),
          clearedCredentials: z
            .array(
              z.object({
                id: z.string().describe('Credential identifier.'),
                name: z.string().describe('Credential name.'),
              })
            )
            .describe(
              'Accounts of the retired workspace the item no longer uses, cleared because `clearCredentials` was set. Empty otherwise.'
            ),
        })
      )
      .describe('The moved items, in the order they were requested.'),
  })
  .meta({
    id: 'V2MovedRetiredWorkspaceItems',
    title: 'Moved retired workspace items',
    description: 'Items moved out of a retired workspace and where they are now.',
  })
export type MovedRetiredWorkspaceItems = z.output<typeof v2MovedRetiredWorkspaceItemsSchema>

/**
 * What a refused item still uses in the retired workspace. A secret is named by its key, and a
 * folder by its path.
 */
const RETIRED_ITEM_DEPENDENCY_KINDS = [
  'workflow',
  'knowledge_base',
  'table',
  'file',
  'credential',
  'environment_variable',
  'mcp_server',
  'custom_tool',
  'skill',
  'sandbox',
  'folder',
  'custom_block',
] as const
export type RetiredItemDependencyKind = (typeof RETIRED_ITEM_DEPENDENCY_KINDS)[number]

/** An item that cannot be moved. The `409` response in the OpenAPI document explains each `reason`. */
const retiredItemBlockerSchema = z.object({
  kind: movableKindSchema,
  id: z.string(),
  /** Null for an item that is not in the workspace. */
  name: z.string().nullable(),
  reason: z.enum([
    'missing_dependency',
    'not_found',
    'already_moved',
    'busy',
    'search_index',
    'source_permissions',
    'too_large',
    'too_many_documents',
    'unchecked_content',
  ]),
  missing: z.array(
    z.object({ kind: z.enum(RETIRED_ITEM_DEPENDENCY_KINDS), id: z.string(), name: z.string() })
  ),
  /** Whether `clearCredentials` would move it: everything it misses is a clearable account. */
  clearable: z.boolean(),
})
export type RetiredItemBlocker = z.output<typeof retiredItemBlockerSchema>

export const RETIRED_ITEMS_NOT_MOVABLE_CODE = 'RETIRED_ITEMS_NOT_MOVABLE'

/** The `details` of the `409` that refuses a move, on both the v2 and the internal route. */
export const retiredItemsNotMovableDetailsSchema = z.object({
  code: z.literal(RETIRED_ITEMS_NOT_MOVABLE_CODE),
  items: z.array(retiredItemBlockerSchema),
})
export type RetiredItemsNotMovableDetails = z.output<typeof retiredItemsNotMovableDetailsSchema>

export const v2MoveRetiredWorkspaceItemsContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/move',
  params: v2RetiredWorkspaceParamsSchema,
  query: noInputSchema,
  body: v2MoveRetiredWorkspaceItemsBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2MovedRetiredWorkspaceItemsSchema) },
})
