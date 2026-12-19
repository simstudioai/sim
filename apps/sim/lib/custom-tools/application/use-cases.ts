import { AuditAction, AuditResourceType } from '@sim/audit'
import { type Principal, resolvePrincipalAttribution } from '@sim/auth/principal'
import type { customTools } from '@sim/db/schema'
import { getErrorMessage, getPostgresErrorCode } from '@sim/utils/errors'
import type { CursorKey, ListSortOrder } from '@/lib/api/list-query'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  customToolDelegationPolicy,
  requireCustomToolUserId,
} from '@/lib/custom-tools/application/authorization'
import { customToolOperations } from '@/lib/custom-tools/application/operations'
import {
  assertStorableCustomToolSchema,
  assertValidCustomToolDeclaration,
} from '@/lib/custom-tools/schema'
import { loadActiveWorkspaceContext } from '@/lib/uploads/contexts/workspace'
import {
  type CustomToolSortBy,
  deleteAvailableCustomTool,
  deleteWorkspaceCustomTool,
  getAvailableCustomTool,
  getAvailableCustomToolsByIds,
  getWorkspaceCustomTool,
  getWorkspaceCustomToolByTitle,
  listCustomTools,
  listWorkspaceCustomTools,
  updateWorkspaceCustomTool,
  upsertCustomTools,
} from '@/lib/workflows/custom-tools/operations'

type CustomToolRow = typeof customTools.$inferSelect
type CustomToolWriteSource = 'api' | 'settings' | 'tool_input'

interface CustomToolWorkspaceContext {
  workspaceId: string
  workspaceOrganizationId: string | null
  allowPersonalApiKeys: boolean
  billedAccountUserId: string
}

interface CustomToolContext extends CustomToolWorkspaceContext {
  tool: CustomToolRow
}

async function resolveWorkspaceContext(workspaceId: string): Promise<CustomToolWorkspaceContext> {
  const context = await loadActiveWorkspaceContext(workspaceId)
  if (!context) throw new OrchestrationError('not_found', 'Workspace not found')
  return context
}

async function resolveWorkspaceToolContext(
  workspaceId: string,
  toolId: string
): Promise<CustomToolContext> {
  const workspace = await resolveWorkspaceContext(workspaceId)
  const tool = await getWorkspaceCustomTool({ workspaceId: workspace.workspaceId, toolId })
  if (!tool) throw new OrchestrationError('not_found', 'Custom tool not found')
  return { ...workspace, tool }
}

function customToolConflict(error: unknown): never {
  if (getPostgresErrorCode(error) === '23505') {
    throw new OrchestrationError(
      'conflict',
      'A custom tool with that title already exists in this workspace'
    )
  }
  const message = getErrorMessage(error, '')
  if (/already exists in this workspace/i.test(message)) {
    throw new OrchestrationError('conflict', message)
  }
  throw error
}

const authorizationOptions = { delegation: customToolDelegationPolicy }

export interface ListWorkspaceCustomToolsInput {
  workspaceId: string
  search?: string
  sortBy?: CustomToolSortBy
  sortOrder?: ListSortOrder
  limit: number
  cursorKeys?: CursorKey[]
}

export const listWorkspaceCustomToolsUseCase = defineAuthorizedWorkspaceUseCase({
  operation: customToolOperations.list,
  resolveContext: ({ input }: { input: ListWorkspaceCustomToolsInput }) =>
    resolveWorkspaceContext(input.workspaceId),
  authorizationOptions,
  async execute({ input, context }) {
    const page = await listWorkspaceCustomTools({ ...input, workspaceId: context.workspaceId })
    return {
      tools: page.data,
      nextCursorKeys: page.nextCursorKeys,
      sortBy: input.sortBy ?? 'createdAt',
      sortOrder: input.sortOrder ?? 'desc',
    }
  },
})

export interface ListAvailableCustomToolsInput {
  workspaceId: string
}

export const listAvailableCustomToolsUseCase = defineAuthorizedWorkspaceUseCase({
  operation: customToolOperations.listAvailable,
  resolveContext: ({ input }: { input: ListAvailableCustomToolsInput }) =>
    resolveWorkspaceContext(input.workspaceId),
  authorizationOptions,
  async execute({ principal, context }) {
    const tools = await listCustomTools({
      userId: requireCustomToolUserId(principal),
      workspaceId: context.workspaceId,
    })
    return { tools }
  },
})

export interface GetWorkspaceCustomToolInput {
  workspaceId: string
  toolId: string
}

export const getWorkspaceCustomToolUseCase = defineAuthorizedWorkspaceUseCase({
  operation: customToolOperations.read,
  resolveContext: ({ input }: { input: GetWorkspaceCustomToolInput }) =>
    resolveWorkspaceToolContext(input.workspaceId, input.toolId),
  authorizationOptions,
  async execute({ context }) {
    return { tool: context.tool }
  },
})

export interface ReadAvailableCustomToolByIdOrTitleInput {
  workspaceId: string
  identifier: string
  lookup: 'id' | 'id_or_title'
}

export const readAvailableCustomToolByIdOrTitleUseCase = defineAuthorizedWorkspaceUseCase({
  operation: customToolOperations.readAvailableByIdOrTitle,
  resolveContext: ({ input }: { input: ReadAvailableCustomToolByIdOrTitleInput }) =>
    resolveWorkspaceContext(input.workspaceId),
  authorizationOptions,
  async execute({ principal, input, context }) {
    const tool = await getAvailableCustomTool({
      identifier: input.identifier,
      userId: requireCustomToolUserId(principal),
      workspaceId: context.workspaceId,
      lookup: input.lookup,
    })
    return { tool }
  },
})

export interface ReadAvailableCustomToolsByIdsInput {
  workspaceId: string
  toolIds: string[]
}

/**
 * {@link readAvailableCustomToolByIdOrTitleUseCase} by id for every tool one caller needs,
 * authorized once and read in at most two statements. Ids that resolve to no tool are absent.
 */
export const readAvailableCustomToolsByIdsUseCase = defineAuthorizedWorkspaceUseCase({
  operation: customToolOperations.readAvailableByIdOrTitle,
  resolveContext: ({ input }: { input: ReadAvailableCustomToolsByIdsInput }) =>
    resolveWorkspaceContext(input.workspaceId),
  authorizationOptions,
  async execute({ principal, input, context }) {
    const tools = await getAvailableCustomToolsByIds({
      ids: input.toolIds,
      userId: requireCustomToolUserId(principal),
      workspaceId: context.workspaceId,
    })
    return { tools }
  },
})

export interface CreateWorkspaceCustomToolInput {
  workspaceId: string
  title: string
  schema: unknown
  code: string
  source?: CustomToolWriteSource
}

export const createWorkspaceCustomToolUseCase = defineAuthorizedWorkspaceUseCase({
  operation: customToolOperations.create,
  resolveContext: ({ input }: { input: CreateWorkspaceCustomToolInput }) =>
    resolveWorkspaceContext(input.workspaceId),
  authorizationOptions,
  async execute({ principal, input, context }) {
    if (
      await getWorkspaceCustomToolByTitle({ workspaceId: context.workspaceId, title: input.title })
    ) {
      throw new OrchestrationError(
        'conflict',
        `A custom tool titled "${input.title}" already exists in this workspace`
      )
    }

    const attribution = resolvePrincipalAttribution(principal, {
      workspaceBillingOwnerUserId: context.billedAccountUserId,
    })
    try {
      const tools = await upsertCustomTools({
        tools: [{ title: input.title, schema: input.schema, code: input.code }],
        workspaceId: context.workspaceId,
        userId: attribution.attributedUserId,
      })
      const tool = tools.find((candidate) => candidate.title === input.title)
      if (!tool) throw new Error(`Custom tool "${input.title}" missing after a successful write`)
      return { tool }
    } catch (error) {
      return customToolConflict(error)
    }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.CUSTOM_TOOL_CREATED,
    resourceType: AuditResourceType.CUSTOM_TOOL,
    resourceId: result.tool.id,
    resourceName: result.tool.title,
    description: `Created custom tool "${result.tool.title}"`,
    metadata: { source: input.source },
  }),
})

interface UpdateCustomToolFields {
  title?: string
  schema?: unknown
  code?: string
  source?: CustomToolWriteSource
}

export interface UpdateWorkspaceCustomToolInput extends UpdateCustomToolFields {
  workspaceId: string
  toolId: string
}

async function ensureTitleAvailable(context: CustomToolContext, title: string): Promise<void> {
  if (title === context.tool.title) return
  if (context.tool.workspaceId === null) return
  const collision = await getWorkspaceCustomToolByTitle({
    workspaceId: context.workspaceId,
    title,
  })
  if (collision && collision.id !== context.tool.id) {
    throw new OrchestrationError(
      'conflict',
      `A custom tool titled "${title}" already exists in this workspace`
    )
  }
}

export const updateWorkspaceCustomToolUseCase = defineAuthorizedWorkspaceUseCase({
  operation: customToolOperations.update,
  resolveContext: ({ input }: { input: UpdateWorkspaceCustomToolInput }) =>
    resolveWorkspaceToolContext(input.workspaceId, input.toolId),
  authorizationOptions,
  async execute({ input, context }) {
    const title = input.title ?? context.tool.title
    await ensureTitleAvailable(context, title)
    const schema = input.schema ?? context.tool.schema
    /**
     * The merged schema, not only a supplied one: this surface parses the tool
     * it returns, so an update that falls back to a stored schema the response
     * cannot serialize used to commit and audit and only then fail — telling
     * the caller the write failed after it had succeeded. Refusing before the
     * write makes that error true.
     */
    assertStorableCustomToolSchema(schema)
    if (input.schema !== undefined) assertValidCustomToolDeclaration(input.schema)
    try {
      const tool = await updateWorkspaceCustomTool({
        workspaceId: context.workspaceId,
        toolId: context.tool.id,
        title,
        schema,
        code: input.code ?? context.tool.code,
      })
      if (!tool) throw new OrchestrationError('not_found', 'Custom tool not found')
      return { tool }
    } catch (error) {
      return customToolConflict(error)
    }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.CUSTOM_TOOL_UPDATED,
    resourceType: AuditResourceType.CUSTOM_TOOL,
    resourceId: result.tool.id,
    resourceName: result.tool.title,
    description: `Updated custom tool "${result.tool.title}"`,
    metadata: { source: input.source },
  }),
})

export interface DeleteWorkspaceCustomToolInput {
  workspaceId: string
  toolId: string
  source?: CustomToolWriteSource
}

export const deleteWorkspaceCustomToolUseCase = defineAuthorizedWorkspaceUseCase({
  operation: customToolOperations.delete,
  resolveContext: ({ input }: { input: DeleteWorkspaceCustomToolInput }) =>
    resolveWorkspaceToolContext(input.workspaceId, input.toolId),
  authorizationOptions,
  async execute({ context }) {
    const deleted = await deleteWorkspaceCustomTool({
      workspaceId: context.workspaceId,
      toolId: context.tool.id,
    })
    if (!deleted) throw new OrchestrationError('not_found', 'Custom tool not found')
    return { tool: context.tool }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.CUSTOM_TOOL_DELETED,
    resourceType: AuditResourceType.CUSTOM_TOOL,
    resourceId: result.tool.id,
    resourceName: result.tool.title,
    description: `Deleted custom tool "${result.tool.title}"`,
    metadata: { source: input.source },
  }),
})

export interface UpsertAvailableCustomToolsInput {
  workspaceId: string
  tools: Array<{ id?: string; title: string; schema: unknown; code: string }>
  source?: CustomToolWriteSource
}

/**
 * The editor's batch save, applied as one transaction. Returns the workspace's
 * tools after the write and, per item, the tool it saved: a workspace tool or
 * the caller's own legacy personal tool its id names was updated in place;
 * otherwise the item was created, found by its title (unique per workspace).
 */
export const upsertAvailableCustomToolsUseCase = defineAuthorizedWorkspaceUseCase({
  operation: customToolOperations.upsert,
  resolveContext: ({ input }: { input: UpsertAvailableCustomToolsInput }) =>
    resolveWorkspaceContext(input.workspaceId),
  authorizationOptions,
  async execute({ principal, input, context }) {
    const userId = requireCustomToolUserId(principal)
    const requestedIds = input.tools.flatMap((item) => (item.id ? [item.id] : []))
    /** Read before the write: an updated personal tool keeps no workspace, so the result cannot name it. */
    const requestedTools =
      requestedIds.length > 0
        ? await getAvailableCustomToolsByIds({
            ids: requestedIds,
            userId,
            workspaceId: context.workspaceId,
          })
        : []
    const personalIds = new Set(
      requestedTools.filter((tool) => tool.workspaceId === null).map((tool) => tool.id)
    )
    let tools: CustomToolRow[]
    try {
      tools = await upsertCustomTools({
        tools: input.tools,
        workspaceId: context.workspaceId,
        userId,
      })
    } catch (error) {
      return customToolConflict(error)
    }
    const workspaceIds = new Set(tools.map((tool) => tool.id))
    const idByTitle = new Map(tools.map((tool) => [tool.title, tool.id]))
    const saved = input.tools.flatMap((item) => {
      if (item.id && workspaceIds.has(item.id)) {
        return [{ id: item.id, title: item.title, created: false, personal: false }]
      }
      if (item.id && personalIds.has(item.id)) {
        return [{ id: item.id, title: item.title, created: false, personal: true }]
      }
      const createdId = idByTitle.get(item.title)
      return createdId ? [{ id: createdId, title: item.title, created: true, personal: false }] : []
    })
    return { tools, saved }
  },
  projectAudit: ({ input, result }) =>
    result.saved.map((tool) => ({
      workspaceId: tool.personal ? null : undefined,
      action: tool.created ? AuditAction.CUSTOM_TOOL_CREATED : AuditAction.CUSTOM_TOOL_UPDATED,
      resourceType: AuditResourceType.CUSTOM_TOOL,
      resourceId: tool.id,
      resourceName: tool.title,
      description: `${tool.created ? 'Created' : 'Updated'} custom tool "${tool.title}"`,
      metadata: { source: input.source },
    })),
})

export interface DeleteAvailableCustomToolInput {
  workspaceId: string
  toolId: string
  source?: CustomToolWriteSource
}

export const deleteAvailableCustomToolUseCase = defineAuthorizedWorkspaceUseCase({
  operation: customToolOperations.deleteAvailable,
  resolveContext: async ({
    principal,
    input,
  }: {
    principal: Principal
    input: DeleteAvailableCustomToolInput
  }): Promise<CustomToolContext> => {
    const workspace = await resolveWorkspaceContext(input.workspaceId)
    const tool = await getAvailableCustomTool({
      identifier: input.toolId,
      userId: requireCustomToolUserId(principal),
      workspaceId: workspace.workspaceId,
      lookup: 'id',
    })
    if (!tool) throw new OrchestrationError('not_found', 'Custom tool not found')
    return { ...workspace, tool }
  },
  authorizationOptions,
  async execute({ principal, context }) {
    const deleted = await deleteAvailableCustomTool({
      workspaceId: context.workspaceId,
      userId: requireCustomToolUserId(principal),
      toolId: context.tool.id,
    })
    if (!deleted) throw new OrchestrationError('not_found', 'Custom tool not found')
    return { tool: context.tool }
  },
  projectAudit: ({ input, result }) => ({
    /** A legacy personal tool belongs to no workspace, so its audit names none. */
    workspaceId: result.tool.workspaceId === null ? null : undefined,
    action: AuditAction.CUSTOM_TOOL_DELETED,
    resourceType: AuditResourceType.CUSTOM_TOOL,
    resourceId: result.tool.id,
    resourceName: result.tool.title,
    description: `Deleted custom tool "${result.tool.title}"`,
    metadata: { source: input.source },
  }),
})
