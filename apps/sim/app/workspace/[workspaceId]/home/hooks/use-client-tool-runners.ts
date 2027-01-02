import { type RefObject, useCallback, useRef } from 'react'
import { isCurrentBrowserToolName } from '@sim/browser-protocol'
import { createLogger } from '@sim/logger'
import { isTerminalToolName } from '@sim/terminal-protocol'
import type { MothershipResourceUpdate } from '@/lib/mothership/resources/types'
import { isWorkflowToolName } from '@/lib/mothership/tools/client-executed-tools'
import { executeBrowserToolOnClient } from '@/lib/mothership/tools/client/browser-tool-execution'
import {
  bindRunToolToExecution,
  executeRunToolOnClient,
} from '@/lib/mothership/tools/client/run-tool-execution'
import { executeTerminalToolOnClient } from '@/lib/mothership/tools/client/terminal-tool-execution'
import { isNativeFileTool, isUserLocalVfsToolCall } from '@/lib/mothership/tools/local-filesystem'
import type { DesktopToolTurn } from '@/app/workspace/[workspaceId]/home/hooks/desktop-tool-lifetimes'
import type { ResourceEventHandler } from '@/app/workspace/[workspaceId]/home/hooks/use-chat'
import type { ChatMessage, ToolCallInfo } from '@/app/workspace/[workspaceId]/home/types'
import { getWorkflowById } from '@/hooks/queries/utils/workflow-cache'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'

const logger = createLogger('useClientToolRunners')

/**
 * Runs a browser tool on the desktop client. The agent's tab reaches the
 * resource strip through the desktop tab list, so nothing is opened here.
 * Replay/exactly-once guarding lives in executeBrowserToolOnClient
 * (sessionStorage-backed, so reloads cannot re-run an action).
 */
export function startClientBrowserTool(
  toolCallId: string,
  toolName: string,
  toolArgs: Record<string, unknown>,
  scopeId: string,
  eventTs?: string,
  desktopTurn?: DesktopToolTurn
): void {
  if (!isCurrentBrowserToolName(toolName)) return
  const lease = desktopTurn?.lease()
  void executeBrowserToolOnClient(
    toolCallId,
    toolName,
    toolArgs,
    scopeId,
    eventTs,
    lease?.signal
  ).finally(() => lease?.release())
}

/**
 * Runs a terminal tool on the desktop client. The agent's shell reaches the
 * resource strip through the desktop tab list, so nothing is opened here.
 * Replay/exactly-once guarding lives in executeTerminalToolOnClient
 * (sessionStorage-backed, so reloads cannot re-run a command).
 */
export function startClientTerminalTool(
  toolCallId: string,
  toolName: string,
  toolArgs: Record<string, unknown>,
  scopeId: string,
  eventTs?: string
): void {
  if (!isTerminalToolName(toolName)) return
  executeTerminalToolOnClient(toolCallId, toolArgs, scopeId, eventTs)
}

interface UseClientToolRunnersOptions {
  workspaceId: string | undefined
  organizationId: string | undefined
  addResource: (resource: MothershipResourceUpdate) => boolean
  onResourceEventRef: RefObject<ResourceEventHandler | undefined>
  chatIdRef: RefObject<string | undefined>
  selectedChatIdRef: RefObject<string | undefined>
}

/**
 * Runs the tools the server hands to this client (workflow runs and local files), each once per
 * tool call, and re-binds workflow runs a reload left executing.
 */
export function useClientToolRunners({
  workspaceId,
  organizationId,
  addResource,
  onResourceEventRef,
  chatIdRef,
  selectedChatIdRef,
}: UseClientToolRunnersOptions) {
  const handledClientWorkflowToolIdsRef = useRef<Set<string> | null>(null)
  const handledClientWorkflowToolIds = (handledClientWorkflowToolIdsRef.current ??= new Set())
  const handledClientLocalFilesystemToolIdsRef = useRef<Set<string> | null>(null)
  const handledClientLocalFilesystemToolIds = (handledClientLocalFilesystemToolIdsRef.current ??=
    new Set())
  const recoveringClientWorkflowToolIdsRef = useRef<Set<string> | null>(null)
  const recoveringClientWorkflowToolIds = (recoveringClientWorkflowToolIdsRef.current ??= new Set())

  const ensureWorkflowToolResource = useCallback(
    (toolArgs: Record<string, unknown>): string | undefined => {
      const targetWorkspaceId =
        typeof toolArgs.workspaceId === 'string' ? toolArgs.workspaceId : workspaceId
      if (!targetWorkspaceId) return undefined
      const targetWorkflowId =
        typeof toolArgs.workflowId === 'string'
          ? toolArgs.workflowId
          : workspaceId
            ? useWorkflowRegistry.getState().activeWorkflowId
            : undefined

      if (!targetWorkflowId) {
        return undefined
      }

      const meta = getWorkflowById(targetWorkspaceId, targetWorkflowId)
      addResource({
        type: 'workflow',
        ...(organizationId ? { workspaceId: targetWorkspaceId } : {}),
        id: targetWorkflowId,
        title: meta?.name ?? 'Workflow',
      })
      onResourceEventRef.current?.(targetWorkflowId)

      return targetWorkflowId
    },
    [addResource, onResourceEventRef, workspaceId, organizationId]
  )

  const startClientWorkflowTool = useCallback(
    (toolCallId: string, toolName: string, toolArgs: Record<string, unknown>) => {
      if (!isWorkflowToolName(toolName)) {
        return
      }
      if (handledClientWorkflowToolIds.has(toolCallId)) {
        return
      }
      if (recoveringClientWorkflowToolIds.has(toolCallId)) {
        return
      }
      handledClientWorkflowToolIds.add(toolCallId)

      ensureWorkflowToolResource(toolArgs)
      executeRunToolOnClient(toolCallId, toolName, toolArgs)
    },
    [ensureWorkflowToolResource, handledClientWorkflowToolIds, recoveringClientWorkflowToolIds]
  )

  const startClientLocalFilesystemTool = useCallback(
    (
      toolCallId: string,
      toolName: string,
      toolArgs: Record<string, unknown>,
      desktopTurn: DesktopToolTurn | undefined
    ) => {
      if (
        !isNativeFileTool(toolName) &&
        (!workspaceId || !isUserLocalVfsToolCall(toolName, toolArgs))
      ) {
        return
      }
      if (handledClientLocalFilesystemToolIds.has(toolCallId)) {
        return
      }
      handledClientLocalFilesystemToolIds.add(toolCallId)
      const lease = desktopTurn?.lease()
      const options = {
        workspaceId,
        chatId: chatIdRef.current ?? selectedChatIdRef.current,
        signal: lease?.signal,
      }
      /**
       * Dynamic on purpose: the local-filesystem executor only runs for desktop-local
       * VFS tool calls, and a static import kept it in the shared chat chunk on every
       * surface that mounts the composer. The guard, the dedupe add, and the option
       * capture above stay synchronous, so re-entrancy behaviour is unchanged. If the
       * chunk fails to load (deploy skew), the server-side tool call must still settle:
       * report an error completion rather than leaving it hanging with the dedupe ref
       * already marked handled.
       */
      import('@/lib/mothership/tools/client/local-filesystem')
        .then(
          (m) => m.executeLocalFilesystemTool(toolCallId, toolName, toolArgs, options),
          async (error) => {
            logger.error('Failed to load local filesystem tool executor', { error })
            /**
             * The recovery itself can reject (the helper chunks or the completion POST can
             * fail for the same reason the executor chunk did). Contain it: an unhandled
             * rejection here would settle nothing and surface as a console error, exactly
             * like the executor's own report-failure path, which also degrades to a log.
             */
            try {
              const [{ reportClientToolCompletion }, { ASYNC_TOOL_CONFIRMATION_STATUS }] =
                await Promise.all([
                  import('@/lib/mothership/tools/client/completion'),
                  import('@/lib/mothership/async-runs/lifecycle'),
                ])
              await reportClientToolCompletion(
                toolCallId,
                ASYNC_TOOL_CONFIRMATION_STATUS.error,
                'Local filesystem tool failed to load'
              )
            } catch (reportError) {
              logger.error('Failed to report local filesystem tool load failure', {
                toolCallId,
                error: reportError,
              })
            }
          }
        )
        .catch((error) => {
          logger.error('Local filesystem tool execution failed unexpectedly', { toolCallId, error })
        })
        .finally(() => lease?.release())
    },
    [chatIdRef, handledClientLocalFilesystemToolIds, selectedChatIdRef, workspaceId]
  )

  const recoverPendingClientWorkflowTools = useCallback(
    async (nextMessages: ChatMessage[]) => {
      const pending: ToolCallInfo[] = []

      for (const message of nextMessages) {
        for (const block of message.contentBlocks ?? []) {
          const toolCall = block.toolCall
          if (!toolCall || !isWorkflowToolName(toolCall.name)) continue
          if (toolCall.status !== 'executing') continue
          if (
            handledClientWorkflowToolIds.has(toolCall.id) ||
            recoveringClientWorkflowToolIds.has(toolCall.id)
          ) {
            continue
          }
          recoveringClientWorkflowToolIds.add(toolCall.id)
          pending.push(toolCall)
        }
      }

      for (const toolCall of pending) {
        try {
          const toolArgs = toolCall.params ?? {}
          const targetWorkflowId = ensureWorkflowToolResource(toolArgs)

          if (targetWorkflowId) {
            const rebound = await bindRunToolToExecution(toolCall.id, targetWorkflowId)
            if (rebound) {
              handledClientWorkflowToolIds.add(toolCall.id)
              continue
            }
          }

          recoveringClientWorkflowToolIds.delete(toolCall.id)
          startClientWorkflowTool(toolCall.id, toolCall.name, toolArgs)
        } finally {
          recoveringClientWorkflowToolIds.delete(toolCall.id)
        }
      }
    },
    [
      ensureWorkflowToolResource,
      handledClientWorkflowToolIds,
      recoveringClientWorkflowToolIds,
      startClientWorkflowTool,
    ]
  )

  return {
    startClientWorkflowTool,
    startClientLocalFilesystemTool,
    recoverPendingClientWorkflowTools,
  }
}
