import { createLogger } from '@sim/logger'
import { omit, toRecord } from '@sim/utils/object'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'
import {
  MothershipStreamV1EventType,
  MothershipStreamV1ResourceOp,
} from '@/lib/mothership/generated/mothership-stream-v1'
import { CopilotResourcesOp } from '@/lib/mothership/observability/trace-attribute-values'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import { withCopilotSpan } from '@/lib/mothership/request/otel'
import type { StreamEvent, ToolCallResult } from '@/lib/mothership/request/types'
import { findNonTabFileIds } from '@/lib/mothership/resources/file-tabs'
import {
  extractDeletedResourcesFromToolResult,
  extractResourcesFromToolResult,
  hasDeleteCapability,
  isResourceToolName,
  persistChatResources,
  removeChatResources,
} from '@/lib/mothership/resources/persistence'
import { searchResultFromToolResult } from '@/lib/mothership/resources/search-tool-result'
import { changeStoredChatResources } from '@/lib/mothership/resources/store'
import {
  getChatResourceWorkspaceId,
  hasValidChatResourceOwner,
  normalizeChatResource,
} from '@/lib/mothership/resources/types'

const logger = createLogger('CopilotResourceEffects')

/**
 * Persist and emit resource events after a successful tool execution.
 *
 * Handles both creation/upsert and deletion of chat resources depending on
 * the tool's capabilities and output shape.
 */
export async function handleResourceSideEffects(
  toolName: string,
  params: Record<string, unknown> | undefined,
  result: ToolCallResult,
  projectedResult: ToolCallResult,
  chatId: string,
  onEvent: ((event: StreamEvent) => void | Promise<void>) | undefined,
  isAborted: () => boolean,
  owner?: { organizationId?: string; workspaceId?: string },
  actorUserId?: string
): Promise<void> {
  // Only organization chats address a workspace; a workspace chat's resources leave it implicit.
  const workspaceId = owner?.organizationId ? owner.workspaceId : undefined
  // Cheap early exit so we don't emit a span for tools that can never
  // produce resources (most of them). The span only shows up for tools
  // that might actually do resource work.
  if (
    !hasDeleteCapability(toolName) &&
    !isResourceToolName(toolName) &&
    !(result.resources && result.resources.length > 0)
  ) {
    return
  }

  return withCopilotSpan(
    TraceSpan.CopilotToolsHandleResourceSideEffects,
    {
      [TraceAttr.ToolName]: toolName,
      [TraceAttr.ChatId]: chatId,
    },
    async (span) => {
      let isDeleteOp = false
      let removedCount = 0
      let upsertedCount = 0

      if (hasDeleteCapability(toolName)) {
        const deleted = extractDeletedResourcesFromToolResult(toolName, params, result.output).map(
          (resource) => {
            const resourceWorkspaceId = getChatResourceWorkspaceId(resource, workspaceId)
            return normalizeChatResource({
              ...omit(resource, ['workspaceId']),
              ...(resourceWorkspaceId ? { workspaceId: resourceWorkspaceId } : {}),
            })
          }
        )
        const projectedDeleted = extractDeletedResourcesFromToolResult(
          toolName,
          params,
          projectedResult.output
        )
        if (deleted.length > 0) {
          isDeleteOp = true
          removedCount = deleted.length
          // Detached from the span lifecycle — the span ends before the
          // DB call completes. That is intentional; we want the span to
          // reflect the synchronous decision + event emission, not the
          // best-effort persistence.
          removeChatResources(chatId, deleted).catch((err) => {
            logger.warn('Failed to remove chat resources after deletion', {
              chatId,
              error: getSafeErrorDiagnostics(err),
            })
          })

          for (let index = 0; index < deleted.length; index += 1) {
            if (isAborted()) break
            const resource = deleted[index]
            const projected = projectedDeleted[index]
            await onEvent?.({
              type: MothershipStreamV1EventType.resource,
              payload: {
                op: MothershipStreamV1ResourceOp.remove,
                resource: {
                  type: resource.type,
                  id: resource.id,
                  ...(resource.workspaceId ? { workspaceId: resource.workspaceId } : {}),
                  ...(resource.owner ? { owner: resource.owner } : {}),
                  title: projected?.title ?? '',
                },
              },
            })
          }
        }
      }

      if (!isDeleteOp && !isAborted()) {
        const rawResources =
          result.resources && result.resources.length > 0
            ? result.resources
            : isResourceToolName(toolName)
              ? extractResourcesFromToolResult(toolName, result.output)
              : []
        const projectedResources =
          result.resources && result.resources.length > 0
            ? (projectedResult.resources ?? [])
            : isResourceToolName(toolName)
              ? extractResourcesFromToolResult(toolName, projectedResult.output)
              : []
        const paired =
          projectedResources.length === rawResources.length
            ? rawResources
                .map((resource, index) => {
                  const resourceWorkspaceId = getChatResourceWorkspaceId(resource, workspaceId)
                  return normalizeChatResource({
                    ...omit(projectedResources[index], ['owner', 'workspaceId']),
                    type: resource.type,
                    id: resource.id,
                    ...(resource.owner ? { owner: resource.owner } : {}),
                    ...(resourceWorkspaceId ? { workspaceId: resourceWorkspaceId } : {}),
                  })
                })
                .filter(hasValidChatResourceOwner)
            : []
        const nonTabFileIds = await findNonTabFileIds(
          paired.flatMap((resource) => (resource.type === 'file' ? [resource.id] : []))
        )
        const resources = paired.filter(
          (resource) => resource.type !== 'file' || !nonTabFileIds.has(resource.id)
        )

        if (resources.length > 0) {
          upsertedCount = resources.length
          logger.info('[file-stream-server] Emitting resource upsert events', {
            toolName,
            chatId,
            resources: resources.map((r) => ({ type: r.type, id: r.id })),
          })
          const upserts = resources.filter(
            (resource) => !('clearViewId' in resource && resource.clearViewId === true)
          )
          persistChatResources(chatId, upserts).catch((err) => {
            logger.warn('Failed to persist chat resources', {
              chatId,
              error: getSafeErrorDiagnostics(err),
            })
          })

          for (const resource of resources) {
            if (isAborted()) break
            if ('clearViewId' in resource && resource.clearViewId === true) {
              const viewId = toRecord(params?.args).viewId
              if (resource.type !== 'table' || typeof viewId !== 'string' || !viewId.trim()) {
                throw new Error('Clearing a saved table view requires its deleted view ID')
              }
              await changeStoredChatResources(chatId, {
                kind: 'clear-view',
                tableId: resource.id,
                viewId,
                ...(resource.workspaceId ? { workspaceId: resource.workspaceId } : {}),
              })
              await onEvent?.({
                type: MothershipStreamV1EventType.resource,
                payload: {
                  op: 'clear_view',
                  resource: {
                    type: 'table',
                    id: resource.id,
                    viewId,
                    ...(resource.workspaceId ? { workspaceId: resource.workspaceId } : {}),
                  },
                },
              })
              continue
            }
            await onEvent?.({
              type: MothershipStreamV1EventType.resource,
              payload: {
                op: MothershipStreamV1ResourceOp.upsert,
                resource,
                ...(toolName === 'search_workspace' && resource.type === 'search'
                  ? {
                      searchResult: searchResultFromToolResult(projectedResult.output, actorUserId),
                    }
                  : {}),
              },
            })
          }
        }
      }

      span.setAttributes({
        [TraceAttr.CopilotResourcesOp]: isDeleteOp
          ? CopilotResourcesOp.Delete
          : upsertedCount > 0
            ? CopilotResourcesOp.Upsert
            : CopilotResourcesOp.None,
        [TraceAttr.CopilotResourcesRemovedCount]: removedCount,
        [TraceAttr.CopilotResourcesUpsertedCount]: upsertedCount,
        [TraceAttr.CopilotResourcesAborted]: isAborted(),
      })
    }
  )
}
