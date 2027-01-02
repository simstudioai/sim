import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { isCurrentBrowserToolName } from '@sim/browser-protocol'
import { isPendingDesktopScopeId } from '@sim/desktop-bridge'
import { useToast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { isTerminalToolName } from '@sim/terminal-protocol'
import { toStringOrNull } from '@sim/utils/coerce'
import { toError } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { toRecordOrNull } from '@sim/utils/object'
import { backoffWithJitter } from '@sim/utils/retry'
import { useQueryClient } from '@tanstack/react-query'
import { usePathname, useRouter } from 'next/navigation'
import {
  ApiClientError,
  getUserFacingErrorMessage,
  isApiClientError,
  isBlockingQueryError,
  isRefusedReadError,
  readableData,
} from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge/search'
import {
  addMothershipChatResourceContract,
  mothershipChatAbortContract,
  removeMothershipChatResourceContract,
  reorderMothershipChatResourcesContract,
} from '@/lib/api/contracts/mothership-chats'
import type { MothershipTableViewContext } from '@/lib/api/contracts/mothership-resources'
import { useSession } from '@/lib/auth/client'
import { buildResourceAttachments } from '@/lib/browser-agent/attachments'
import { cancelActiveBrowserTools, initBrowserAgentTransport } from '@/lib/browser-agent/transport'
import { MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import { withinDeadline } from '@/lib/core/utils/deadline'
import { readSSELines } from '@/lib/core/utils/sse'
import { getDesktopBridge, getDesktopChatCapabilities } from '@/lib/desktop'
import {
  activateDesktopChatScopes,
  desktopChatScopeId,
  discardDesktopChatScopes,
  migrateDesktopChatScopes,
  PENDING_CHAT_KEY_PREFIX,
} from '@/lib/desktop/chat-scope'
import { getMothershipAttachmentPreviewUrl } from '@/lib/mothership/chat/attachment-preview'
import { UNAVAILABLE_CONTEXT_NOTICE } from '@/lib/mothership/chat/context'
import { toDisplayMessage } from '@/lib/mothership/chat/display-message'
import { getLiveAssistantMessageId } from '@/lib/mothership/chat/live-message-id'
import {
  isUnsettledToolState,
  type PersistedFileAttachment,
  type PersistedMessage,
} from '@/lib/mothership/chat/persisted-message'
import {
  restoreRevealedSimKeysForMessage,
  type RevealedSimKeysByMessage,
} from '@/lib/mothership/chat/sim-key-redaction'
import {
  MOTHERSHIP_CHAT_API_PATH,
  MOTHERSHIP_CHAT_ID_HEADER,
  MOTHERSHIP_DESKTOP_EXECUTOR_HEADER,
  MOTHERSHIP_STREAM_REPLAY_HEADER,
} from '@/lib/mothership/constants'
import { sendMothershipMessage } from '@/lib/mothership/events'
import type { AssistantSearchLevel } from '@/lib/mothership/generated/assistant'
import { WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import {
  isTerminalStreamStatus,
  parsePersistedStreamEventEnvelopeJson,
} from '@/lib/mothership/request/session/contract'
import type { FilePreviewSession } from '@/lib/mothership/request/session/file-preview-session-contract'
import { canDisplayResource } from '@/lib/mothership/resources/availability'
import { ResourcePersistenceQueue } from '@/lib/mothership/resources/client-persistence-queue'
import {
  type ChatResourceAddress,
  chatResourceKeyFor,
  getChatResourceSelectionId,
  isAddressableResource,
  isEphemeralResource,
  mergeChatResource,
  type MothershipResourceUpdate,
  reorderStoredChatResources,
  sanitizeChatResources,
} from '@/lib/mothership/resources/types'
import { isWorkflowToolName } from '@/lib/mothership/tools/client-executed-tools'
import { executeBrowserToolOnClient } from '@/lib/mothership/tools/client/browser-tool-execution'
import { executeComputerToolOnClient } from '@/lib/mothership/tools/client/computer-tool-execution'
import {
  bindRunToolToExecution,
  executeRunToolOnClient,
  stopRunToolExecutions,
} from '@/lib/mothership/tools/client/run-tool-execution'
import { executeTerminalToolOnClient } from '@/lib/mothership/tools/client/terminal-tool-execution'
import { setCurrentChatTraceparent } from '@/lib/mothership/tools/client/trace-context'
import { isNativeFileTool, isUserLocalVfsToolCall } from '@/lib/mothership/tools/local-filesystem'
import { answerWaitForUser, isWaitForUserAnswered } from '@/lib/mothership/tools/wait-for-user'
import { initTerminalTransport } from '@/lib/terminal/transport'
import { getQueryClient } from '@/app/_shell/providers/get-query-client'
import { chatUrl } from '@/app/workspace/[workspaceId]/home/hooks/chat-url'
import {
  type DesktopToolSession,
  desktopToolSession,
  type DesktopToolTurn,
  stopDesktopTools,
} from '@/app/workspace/[workspaceId]/home/hooks/desktop-tool-lifetimes'
import { useFilePreviewController } from '@/app/workspace/[workspaceId]/home/hooks/preview'
import {
  captureResourceActivityScope,
  clearResourceActivityScope,
  clearTrackedResourceActivity,
  createResourceActivityTracker,
  excludeActivityOwnedBy,
  type ResourceActivityTracker,
  setTrackedBrowserRun,
  trackTerminalToolCall,
} from '@/app/workspace/[workspaceId]/home/hooks/resource-activity'
import {
  INPUT_APPLIED_CODE,
  type LiveRun,
  readSteerDisposition,
  shouldSteer,
  STEER_RESOLUTION_ATTEMPTS,
  steeredEntry,
  steerLiveRun,
  withSteer,
} from '@/app/workspace/[workspaceId]/home/hooks/steer'
import {
  applyTurnTerminal,
  createStreamLoopContext,
  dispatchStreamEvent,
  finalizeResidualToolCalls,
} from '@/app/workspace/[workspaceId]/home/hooks/stream'
import { useChatPlanRequired } from '@/app/workspace/[workspaceId]/home/hooks/use-chat-plan-required'
import { useNativeActiveTabIds } from '@/app/workspace/[workspaceId]/home/hooks/use-desktop-tab-resources'
import { useMothershipChatOlderMessages } from '@/app/workspace/[workspaceId]/home/hooks/use-mothership-chat-older-messages'
import { resolveEffectiveResourceId } from '@/app/workspace/[workspaceId]/home/resource-view-policy'
import { ToolCallStatus } from '@/app/workspace/[workspaceId]/home/types'
import {
  fetchMothershipChatActiveStreamId,
  fetchMothershipChatHistory,
  type MothershipChatHistory,
  mothershipChatHistoryQueryOptions,
  mothershipChatKeys,
  refreshMothershipChatLists,
  saveMothershipChatEffort,
  useMothershipChatHistory,
} from '@/hooks/queries/mothership-chats'
import { fetchWorkflowEnvelope } from '@/hooks/queries/utils/fetch-workflow-envelope'
import { getFolderMap } from '@/hooks/queries/utils/folder-cache'
import { invalidateWorkflowSelectors } from '@/hooks/queries/utils/invalidate-workflow-lists'
import { getTopInsertionSortOrder } from '@/hooks/queries/utils/top-insertion-sort-order'
import { getWorkflowById, getWorkflows } from '@/hooks/queries/utils/workflow-cache'
import { getWorkflowListQueryOptions } from '@/hooks/queries/utils/workflow-list-query'
import { workflowKeys } from '@/hooks/queries/workflows'
import { snapAllSmoothText } from '@/hooks/use-smooth-text'
import { useChatPlanModalStore } from '@/stores/modals/chat-plan/store'
import { useMothershipEffortStore } from '@/stores/mothership-effort/store'
import {
  liveQueueKey,
  liveQueuePosition,
  useMothershipQueueStore,
} from '@/stores/mothership-queue/store'
import type {
  QueuedMothershipMessage,
  QueuedSendHandoffSeed,
} from '@/stores/mothership-queue/types'
import type { ChatContext } from '@/stores/panel'
import { useTableViewPinStore } from '@/stores/table/view-pin/store'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import type { WorkflowMetadata } from '@/stores/workflows/registry/types'
import type {
  ChatError,
  ChatMessage,
  ChatMessageContext,
  ChatRequestMode,
  ContentBlock,
  FileAttachmentForApi,
  MothershipResource,
  QueuedMessage,
  SendPayload,
  ToolCallInfo,
} from '../types'
import {
  buildAssistantSnapshotMessage,
  buildChatHistoryHydrationKey,
  getReplayCompletedWorkflowToolCallIds,
  hasTerminalPersistedAssistantForStream,
  markMessageStopped,
  reconcileLiveAssistantTurn,
  type ReconnectReplaySelection,
  selectReconnectReplayState,
} from './message-reconcile'
import {
  clearQueuedSendHandoffClaim,
  clearQueuedSendHandoffState,
  hasQueuedSendHandoffClaimOwner,
  queuedSendHandoffClaimRetryDelay,
  queuedSendHandoffResolveRetryDelay,
  readQueuedSendHandoffClaim,
  readQueuedSendHandoffState,
  writeQueuedSendHandoffClaim,
  writeQueuedSendHandoffState,
} from './send-handoff'
import {
  acceptedMessageIds,
  holdsPlace,
  needsResendCheck,
  requeuedFields,
  type RequeueReason,
  type ResendVerdict,
  resendVerdict,
  sendPayload,
  sendRetry,
  withoutRequeueFields,
} from './send-queue-policy'
import {
  buildReplayStream,
  createStreamSchemaValidationError,
  isAlreadyProcessedStreamCursor,
  isStreamGoneError,
  isStreamSchemaValidationError,
  parseStreamBatchResponse,
  resolveChatIdFromStreamBatch,
  type StreamBatchResponse,
  StreamGoneError,
} from './stream-protocol'

interface SendMessageOptions {
  /**
   * Message id of a prior attempt this send retries, set when recovering a send
   * an unmount cleanup withdrew. Reusing it lets the server deduplicate the two
   * attempts instead of opening a second chat.
   */
  resumeUserMessageId?: string
  /** Assistant searches the workspace and acts through the caller's connected accounts. */
  requestMode?: ChatRequestMode
  assistantSearch?: WorkspaceSearchFilters
  assistantSearchLevel?: AssistantSearchLevel
}

interface FinalizeOptions {
  error?: boolean
  targetChatId?: string
  /** A lost transport must remain recoverable while the server is still running. */
  streamTerminal?: boolean
}

/**
 * Why the hook re-attaches to the chat's running turn: the browser returned
 * (`pageshow`, `visible`, `online`), an exhausted reconnect rechecks, or a send
 * was refused because that turn holds the chat.
 */
type ActiveStreamRecoveryReason =
  'pageshow' | 'visible' | 'online' | 'exhausted_recheck' | 'busy_refusal'

/**
 * A send handed back to the caller instead of rendered. `userMessageId` is what
 * a retry reuses so the server deduplicates the two attempts; `reason` decides
 * how it goes back to the queue (`requeuedFields`).
 */
interface WithdrawnSendResult {
  userMessageId: string
  reason: RequeueReason
  /** Whether the server may hold `userMessageId`; see `admissionUnknown` in `startSendMessage`. */
  admissionUnknown: boolean
}

/**
 * `true` when the send owns the transcript (rendered, or handed to reconnect),
 * `false` when the caller should restore the queue entry, and the object form
 * when the send was withdrawn: by an unmount cleanup, because it never reached
 * the server, or because another turn held the chat.
 */
type StartSendMessageResult = boolean | WithdrawnSendResult

interface StartSendMessageOptions {
  /** Awaited before dispatch. Defaults to the hook's in-flight stop, if any. */
  pendingStop?: Promise<void> | null
  /** Runs once the optimistic user/assistant pair is in the transcript. */
  onOptimisticSendApplied?: () => void
  /** Seed for a queued send that superseded a stopped stream. */
  queuedSendHandoff?: QueuedSendHandoffSeed
  /**
   * Message id of a prior attempt this send retries. Reusing it is what makes
   * the retry safe: the server deduplicates against that attempt rather than
   * opening a second chat and billing a second turn.
   */
  resumeUserMessageId?: string
  /** The queued entry's `admissionUnknown`, for the id it reuses. */
  admissionUnknown?: boolean
  requestMode?: ChatRequestMode
  assistantSearch?: WorkspaceSearchFilters
  assistantSearchLevel?: AssistantSearchLevel
}

/** Stop must preserve send admission even when it precedes the first response byte. */
interface PendingChatAdmission {
  userMessageId: string
  chatKey: string
  controller: AbortController
  settled: Promise<string | undefined>
  /** What an unmount would withdraw, if it ran before the server answered. */
  send: WithdrawnSend
  /** The user stopped this send before the server answered, so a refusal drops it. */
  stopped?: boolean
}

/** A send an unmount cleanup withdrew, as handed to the next chat surface. */
interface WithdrawnSend extends SendPayload {
  userMessageId: string
}

export interface UseChatReturn {
  messages: ChatMessage[]
  isChatHistoryPending: boolean
  /**
   * Present while the chat's read has failed for a reason a retry can fix, so its transcript is
   * unknown rather than empty. Absent when the server refused the read (`isChatUnavailable`).
   */
  retryChatHistory?: () => void
  /** The server refused the chat's read: deleted, no longer the viewer's, or signed out. */
  isChatUnavailable: boolean
  /** The failed first read is running again. */
  isRetryingChatHistory: boolean
  isSending: boolean
  /** Why a send, stop, reconnect or later history read failed. */
  error: ChatError | null
  resolvedChatId: string | undefined
  /** Existing chat id, or the short-lived provisional scope before first send. */
  desktopScopeId: string
  sendMessage: (
    message: string,
    fileAttachments?: FileAttachmentForApi[],
    contexts?: ChatContext[],
    options?: SendMessageOptions
  ) => Promise<void>
  /** Stops the running turn. A failed Stop shows as `error`, so this never rejects. */
  stopGeneration: () => Promise<void>
  resources: MothershipResource[]
  activeResourceId: string | null
  setActiveResourceId: (id: string | null) => void
  addResource: (resource: MothershipResourceUpdate) => boolean
  setTableViewContext: (tableId: string, context: MothershipTableViewContext) => void
  removeResource: (resource: ChatResourceAddress) => void
  reorderResources: (resources: MothershipResource[]) => void
  messageQueue: QueuedMessage[]
  removeFromQueue: (id: string) => void
  sendNow: (id?: string) => Promise<void>
  editQueuedMessage: (id: string) => QueuedMessage | undefined
  cancelQueueEdit: () => void
  editingQueuedId: string | null
  dispatchingHeadId: string | null
  previewSession: FilePreviewSession | null
  getCurrentRequestId: () => string | undefined
}

const RECONNECT_TAIL_ERROR: ChatError = {
  title: "Couldn't resume response",
  description: 'The latest response may be incomplete',
}
/** A failed first read with nothing on screen shows the Retry screen instead. */
const CHAT_HISTORY_LOAD_ERROR: ChatError = { title: "Couldn't load chat history" }

/** A failure's fixed title, with the caught error's message as detail when it has one. */
function chatErrorFrom(title: string, err: unknown): ChatError {
  const description = getUserFacingErrorMessage(err, '')
  return description ? { title, description } : { title }
}
const MAX_RECONNECT_ATTEMPTS = 10
const RECONNECT_BASE_DELAY_MS = 1000
const RECONNECT_MAX_DELAY_MS = 30_000
const RECONNECT_EXHAUSTED_RECHECK_MS = 30_000
const STREAM_BATCH_FETCH_TIMEOUT_MS = 10_000
/** Both live transports heartbeat every 15s; three missed heartbeats trigger cursor recovery. */
const STREAM_IDLE_TIMEOUT_MS = 45_000
const STREAM_CHAT_ID_RESOLVE_TIMEOUT_MS = 10_000
const CHAT_HISTORY_RECOVERY_TIMEOUT_MS = 10_000
/** Backoff for re-reading a transcript the server has not yet saved a finished turn into. */
const PERSISTED_TURN_REFETCH_BASE_MS = 250
const PERSISTED_TURN_REFETCH_MAX_DELAY_MS = 5_000
/** How long a finished turn's save is waited for; a slow save still lands well inside it. */
const PERSISTED_TURN_WAIT_MS = 120_000
/** How long a Stop's abort request may take before the Stop counts as failed. */
const STOP_REQUEST_TIMEOUT_MS = 15_000
const DETACHED_CHAT_RETRY_BASE_MS = 1000
const DETACHED_CHAT_RETRY_MAX_MS = 30_000

/** Bounds the transcript read an applied steer's shown copy waits on before it goes. */
const TRANSCRIPT_READ_TIMEOUT_MS = 10_000

// Stable empty array — sharing one reference keeps the selector from
// re-rendering on unrelated store writes.
const EMPTY_MESSAGE_QUEUE: QueuedMothershipMessage[] = []

const UNAVAILABLE_QUEUED_CONTEXT_ERROR =
  'Some queued context is unavailable. Edit the message before sending'

const logger = createLogger('useChat')

/**
 * The reconnect query for a stream. Once a stream was re-synced from the worker's log,
 * its cursors are log positions, so every later read names the log as its source and
 * is never served from the replay ring, even one that restarted and grew past them.
 */
function streamReconnectQuery(streamId: string, afterCursor: string, fromLog: boolean): string {
  return `streamId=${encodeURIComponent(streamId)}&after=${encodeURIComponent(afterCursor)}${fromLog ? '&source=log' : ''}`
}

/** A stream read the server refused, as an error that keeps its status. */
function streamRequestError(status: number, message: string): ApiClientError {
  return new ApiClientError({ status, message: `${message}: ${status}`, body: null })
}

/** The viewer lost access to the stream (signed out or forbidden), so reconnecting cannot succeed. */
function isStreamAccessRefused(error: unknown): boolean {
  return isApiClientError(error) && (error.status === 401 || error.status === 403)
}

/**
 * Fire-and-forget desktop-surface handoff between chat scopes: drops an
 * abandoned pending scope (never a durable one) before activating the next.
 * Failures are swallowed — scope lifecycle must never block chat navigation.
 */
function transitionDesktopScopes(
  previousScopeId: string,
  nextScopeId: string,
  canDiscardPrevious = true
): void {
  void (async () => {
    if (
      canDiscardPrevious &&
      isPendingDesktopScopeId(previousScopeId) &&
      previousScopeId !== nextScopeId
    ) {
      await discardDesktopChatScopes(previousScopeId)
    }
    await activateDesktopChatScopes(nextScopeId)
  })().catch(() => {})
}

type QueueDispatchAction = { type: 'send_head'; epoch: number }

type QueueDispatchActionInput = { type: 'send_head' }

type ActiveTurn = {
  userMessageId: string
  assistantMessageId: string
  optimisticUserMessage: ChatMessage
  optimisticAssistantMessage: ChatMessage
  pendingChatKey: string
  desktopScopeId: string
}

interface CompletedTurn {
  chatId: string
  userMessage: PersistedMessage
  assistantMessage: PersistedMessage
}

function retainCompletedTurn(
  messages: PersistedMessage[],
  turn: CompletedTurn
): PersistedMessage[] {
  const withOwner = messages.some((message) => message.id === turn.userMessage.id)
    ? messages
    : [...messages, turn.userMessage]
  return reconcileLiveAssistantTurn({
    messages: withOwner,
    streamId: turn.userMessage.id,
    liveAssistant: turn.assistantMessage,
    activeStreamId: null,
  })
}

interface DetachedChatResolution {
  chatId?: string
  terminal: boolean
}

interface ActiveQueuedSendHandoffRecovery {
  id: string
  ownerId: string
}

function createTimeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms)
  }
  if (typeof AbortController === 'undefined') return undefined

  const controller = new AbortController()
  const timeout = setTimeout(() => {
    controller.abort(new Error(`Operation timed out after ${ms}ms`))
  }, ms)
  controller.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true })
  return controller.signal
}

function combineAbortSignals(...signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const activeSignals = signals.filter((signal): signal is AbortSignal => Boolean(signal))
  if (activeSignals.length === 0) return undefined
  if (activeSignals.length === 1) return activeSignals[0]
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    return AbortSignal.any(activeSignals)
  }
  if (typeof AbortController === 'undefined') return activeSignals[0]

  const controller = new AbortController()
  const abortFromSource = (source: AbortSignal) => {
    cleanup()
    controller.abort(source.reason)
  }
  const listeners = activeSignals.map((signal) => {
    const listener = () => abortFromSource(signal)
    signal.addEventListener('abort', listener, { once: true })
    return { signal, listener }
  })
  function cleanup() {
    for (const { signal, listener } of listeners) {
      signal.removeEventListener('abort', listener)
    }
  }
  for (const signal of activeSignals) {
    if (signal.aborted) {
      abortFromSource(signal)
      break
    }
  }
  controller.signal.addEventListener('abort', cleanup, { once: true })
  return controller.signal
}

function createAbortError(signal: AbortSignal): Error {
  const error = new Error(signal.reason ? String(signal.reason) : 'Operation aborted')
  error.name = 'AbortError'
  return error
}

async function sleepWithAbort(ms: number, signal?: AbortSignal) {
  if (!signal) {
    await sleep(ms)
    return
  }
  if (signal.aborted) throw createAbortError(signal)

  let cleanup: (() => void) | undefined
  await Promise.race([
    sleep(ms),
    new Promise<never>((_, reject) => {
      const onAbort = () => reject(createAbortError(signal))
      cleanup = () => signal.removeEventListener('abort', onAbort)
      signal.addEventListener('abort', onAbort, { once: true })
    }),
  ]).finally(() => cleanup?.())
}

/** Resolves a detached stream until it has a durable chat owner or reaches a terminal state. */
export async function waitForDetachedChatResolution(
  resolve: () => Promise<DetachedChatResolution>,
  signal: AbortSignal
): Promise<DetachedChatResolution> {
  let attempt = 1
  while (true) {
    if (signal.aborted) throw createAbortError(signal)
    const resolution = await resolve()
    if (signal.aborted) throw createAbortError(signal)
    if (resolution.chatId || resolution.terminal) return resolution
    await sleepWithAbort(
      backoffWithJitter(attempt, null, {
        baseMs: DETACHED_CHAT_RETRY_BASE_MS,
        maxMs: DETACHED_CHAT_RETRY_MAX_MS,
      }),
      signal
    )
    attempt++
  }
}

/** The abort reason of the user's Stop. */
const USER_STOP_ABORT_REASON = 'user_stop:client_stopGeneration'

/**
 * Runs a browser tool on the desktop client. The agent's tab reaches the
 * resource strip through the desktop tab list, so nothing is opened here.
 * Replay/exactly-once guarding lives in executeBrowserToolOnClient
 * (sessionStorage-backed, so reloads cannot re-run an action).
 */
function startClientBrowserTool(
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
function startClientTerminalTool(
  toolCallId: string,
  toolName: string,
  toolArgs: Record<string, unknown>,
  scopeId: string,
  eventTs?: string
): void {
  if (!isTerminalToolName(toolName)) return
  executeTerminalToolOnClient(toolCallId, toolArgs, scopeId, eventTs)
}

function buildRecoverySubjectKey(
  chatId: string | undefined,
  selectedChatId: string | undefined
): string {
  return `${chatId ?? ''}:${selectedChatId ?? ''}`
}

/** Adds a workflow to the React Query cache with a top-insertion sort order if it doesn't already exist. */
function ensureWorkflowInRegistry(resourceId: string, title: string, workspaceId: string): boolean {
  const workflows = getWorkflows(workspaceId)
  if (workflows.some((w) => w.id === resourceId)) return false
  const sortOrder = getTopInsertionSortOrder(
    Object.fromEntries(workflows.map((w) => [w.id, w])),
    getFolderMap(workspaceId),
    workspaceId,
    null
  )
  const newMetadata: WorkflowMetadata = {
    id: resourceId,
    name: title,
    lastModified: new Date(),
    createdAt: new Date(),
    workspaceId,
    folderId: null,
    sortOrder,
  }
  const queryClient = getQueryClient()
  const key = workflowKeys.list(workspaceId, 'active')
  queryClient.setQueryData<WorkflowMetadata[]>(key, (current) => {
    const next = current ?? workflows
    if (next.some((workflow) => workflow.id === resourceId)) {
      return next
    }

    return [...next, newMetadata]
  })
  void invalidateWorkflowSelectors(queryClient, workspaceId)
  return true
}

/**
 * Hydrated workflow resources whose workflow exists neither in the fetched
 * server list nor in the local cache. The cache term protects a workflow the
 * agent created after the list snapshot was taken — the stream's registry
 * insert lands it in the cache before any refetch does.
 */
export function selectDeletedWorkflowResources(
  workflowResources: MothershipResource[],
  fetchedWorkflowIds: ReadonlySet<string>,
  cachedWorkflows: readonly WorkflowMetadata[]
): MothershipResource[] {
  const cachedIds = new Set(cachedWorkflows.map((workflow) => workflow.id))
  return workflowResources.filter(
    (resource) => !fetchedWorkflowIds.has(resource.id) && !cachedIds.has(resource.id)
  )
}

export interface ResourceEventOptions {
  activate?: boolean
  tableViewId?: string
}

export type ResourceEventHandler = (resourceId: string, options?: ResourceEventOptions) => void

/**
 * Whether a streamed resource event requests activation of its tab. The view
 * may still preserve an explicit user collapse or selection and surface the
 * event through an activity marker instead.
 */
export function shouldActivateResourceEvent(
  _activeResourceId: string | null,
  _resourceId: string,
  options?: ResourceEventOptions
): boolean {
  return options?.activate !== false
}

/**
 * Whether a fresh outbound message must join the chat's send queue instead of
 * dispatching directly. Queueing while a send or stop is in flight is the
 * obvious half; the queued-ahead term preserves FIFO across the
 * streaming→idle boundary — a message queued while the previous turn streamed
 * must reach the model before one typed after that turn ended but before the
 * queue drained. Without it the fresh send jumps the queue and both the
 * transcript and the model see the user's messages in swapped order. The two
 * signals never gap mid-dispatch: a queued message stays in the queue until
 * its optimistic send applies, which is after the in-flight flag is set.
 */
export function shouldQueueOutgoingMessage(
  sendInFlight: boolean,
  stopPending: boolean,
  queuedAheadCount: number
): boolean {
  return sendInFlight || stopPending || queuedAheadCount > 0
}

export interface UseChatOptions {
  /** Lets an embedded surface keep its own URL when a new chat is admitted. */
  onChatIdResolved?: (chatId: string) => void
  /** Intent for new turns; persisted chat intent remains authoritative on reload. */
  requestMode?: ChatRequestMode
  /** The in-app page the desktop app opens from a finished turn's notification. Default: the chat's. */
  notificationRoute?: string
  onResourceEvent?: ResourceEventHandler
  apiPath?: string
  stopPath?: string
  workflowId?: string
  onTitleUpdate?: () => void
  onStreamEnd?: (chatId: string, messages: ChatMessage[]) => void
  initialActiveResourceId?: string | null
  /**
   * Controlled binding for the active resource id, supplied as a
   * `[value, setValue]` tuple (e.g. a URL-backed nuqs `useQueryState`). When
   * provided, it is the single source of truth for the selected resource — the
   * hook reads and writes it directly instead of owning the state internally,
   * so no effect-sync mirror is needed. When omitted, `useChat` owns the state
   * via local `useState` (seeded from `initialActiveResourceId`); this is the
   * mode used by the socket-synced workflow editor copilot, whose resource
   * selection intentionally stays out of the URL.
   */
  activeResourceState?: [string | null, Dispatch<SetStateAction<string | null>>]
  /**
   * Whether this surface projects the desktop app's browser and terminal tabs
   * into its resources. Only then does the shown resource depend on which tab
   * the desktop app displays.
   */
  projectsDesktopTabs?: boolean
  /** Fired when the server's `traceparent` response header arrives, before any stream content. */
  onRequestStarted?: (info: { requestId: string; userMessageId: string }) => void
}

interface RetryReconnectOptions {
  streamId: string
  assistantId: string
  gen: number
  targetChatId?: string
  shouldContinue?: () => boolean
  /** Whether running out schedules the one recheck; a recheck itself does not schedule another. */
  recheckWhenExhausted?: boolean
}

interface ActiveStreamRecovery {
  subjectKey: string
  controller: AbortController
  promise: Promise<void>
}

type StopGenerationMode = 'normal' | 'queued-handoff'

interface StopGenerationOptions {
  mode?: StopGenerationMode
}

export function getMothershipUseChatOptions(
  options: Pick<
    UseChatOptions,
    | 'onResourceEvent'
    | 'onStreamEnd'
    | 'initialActiveResourceId'
    | 'activeResourceState'
    | 'onRequestStarted'
    | 'requestMode'
    | 'notificationRoute'
  > = {}
): UseChatOptions {
  return {
    apiPath: MOTHERSHIP_CHAT_API_PATH,
    stopPath: '/api/mothership/chat/stop',
    projectsDesktopTabs: true,
    ...options,
  }
}

export function getWorkflowCopilotUseChatOptions(
  options: Pick<
    UseChatOptions,
    'workflowId' | 'onTitleUpdate' | 'onStreamEnd' | 'onRequestStarted'
  > = {}
): UseChatOptions {
  return {
    apiPath: MOTHERSHIP_CHAT_API_PATH,
    stopPath: '/api/mothership/chat/stop',
    ...options,
  }
}

/** Removes a queued send and the handoff state and claim kept for it. */
function discardQueuedSend(chatKey: string, id: string): void {
  clearQueuedSendHandoffState(id)
  clearQueuedSendHandoffClaim(id)
  useMothershipQueueStore.getState().remove(chatKey, id)
}

export function useChat(
  owner: string | { organizationId: string },
  initialChatId?: string,
  options?: UseChatOptions
): UseChatReturn {
  const { toast } = useToast()
  const workspaceId = typeof owner === 'string' ? owner : undefined
  const organizationId = typeof owner === 'string' ? undefined : owner.organizationId
  const scopeKey = typeof owner === 'string' ? owner : `organization:${owner.organizationId}`
  const session = useSession()
  const viewerId = session.data?.user?.id
  const pathname = usePathname()
  const router = useRouter()
  const queryClient = useQueryClient()
  const chatPlanRequired = useChatPlanRequired()
  const [pendingMessages, setPendingMessages] = useState<ChatMessage[]>([])
  const [completedTurn, setCompletedTurn] = useState<CompletedTurn | null>(null)
  const completedTurnRef = useRef<CompletedTurn | null>(null)
  const updateCompletedTurn = useCallback((turn: CompletedTurn | null) => {
    // A queued send can start before React commits the completed turn.
    completedTurnRef.current = turn
    setCompletedTurn(turn)
  }, [])
  const [isSending, setIsSending] = useState(false)
  const [error, setError] = useState<ChatError | null>(null)
  const [resolvedChatId, setResolvedChatId] = useState<string | undefined>(initialChatId)
  const onChatIdResolvedRef = useRef(options?.onChatIdResolved)
  onChatIdResolvedRef.current = options?.onChatIdResolved
  const [queuedHandoffRecoveryEpoch, setQueuedHandoffRecoveryEpoch] = useState(0)
  const [resources, setResources] = useState<MothershipResource[]>([])
  const internalActiveResourceState = useState<string | null>(
    options?.initialActiveResourceId ?? null
  )
  /**
   * Prefer a caller-supplied controlled binding (URL-backed nuqs on the home/Chat
   * surface) so the URL is the single source of truth; fall back to internal state
   * for the workflow editor copilot, which keeps resource selection out of the URL.
   */
  const [activeResourceId, setActiveResourceId] =
    options?.activeResourceState ?? internalActiveResourceState
  const onResourceEventRef = useRef(options?.onResourceEvent)
  const revealedSimKeysRef = useRef<RevealedSimKeysByMessage | null>(null)
  const revealedSimKeys = (revealedSimKeysRef.current ??= new Map())
  onResourceEventRef.current = options?.onResourceEvent
  const apiPathRef = useRef(options?.apiPath ?? MOTHERSHIP_CHAT_API_PATH)
  apiPathRef.current = options?.apiPath ?? MOTHERSHIP_CHAT_API_PATH
  const stopPathRef = useRef(options?.stopPath ?? '/api/mothership/chat/stop')
  stopPathRef.current = options?.stopPath ?? '/api/mothership/chat/stop'
  const pendingStopPromiseRef = useRef<Promise<void> | null>(null)
  const pendingStopModeRef = useRef<StopGenerationMode | null>(null)
  const workflowIdRef = useRef(options?.workflowId)
  workflowIdRef.current = options?.workflowId
  /** Identifies this chatless surface across mounts, for the sends it holds. */
  const heldSendSurface = `${scopeKey}:${options?.workflowId ?? 'home'}`
  const heldSendSurfaceRef = useRef(heldSendSurface)
  heldSendSurfaceRef.current = heldSendSurface
  /** Withdrawn first messages the unmount queued itself, so their handoff is skipped. */
  const withdrawnHeldAtUnmountRef = useRef<Set<string> | null>(null)
  const onTitleUpdateRef = useRef(options?.onTitleUpdate)
  onTitleUpdateRef.current = options?.onTitleUpdate
  const notificationRouteRef = useRef(options?.notificationRoute)
  notificationRouteRef.current = options?.notificationRoute
  const onStreamEndRef = useRef(options?.onStreamEnd)
  onStreamEndRef.current = options?.onStreamEnd
  const onRequestStartedRef = useRef(options?.onRequestStarted)
  onRequestStartedRef.current = options?.onRequestStarted

  const getCurrentRequestId = useCallback(() => {
    const traceId = streamTraceparentRef.current?.split('-')[1] ?? ''
    return /^[0-9a-f]{32}$/.test(traceId) ? traceId : undefined
  }, [])

  const clearQueueDispatchState = useCallback(() => {
    queueDispatchEpochRef.current++
    queueDispatchActionsRef.current = []
    queuedMessageDispatchIds.clear()
    userRemovedDuringDispatch.clear()
    queueDispatchTaskRef.current = null
    setDispatchingHeadId(null)
  }, [])
  const resourcesRef = useRef(resources)
  resourcesRef.current = resources
  /**
   * Stored resources this client cannot display — the desktop-only panels when
   * there is no bridge. Held so they survive a session that never shows them:
   * a reorder sends the full stored set, and the server rejects one that does
   * not match what it has, so leaving them out would both break reordering and
   * make the tabs disappear for the desktop app too.
   */
  const undisplayableResourcesRef = useRef<MothershipResource[]>([])
  const workspaceIdRef = useRef(workspaceId)
  workspaceIdRef.current = workspaceId
  const resourcePersistenceQueueRef = useRef<ResourcePersistenceQueue | null>(null)
  const pendingResourceReordersRef = useRef<Map<string, MothershipResource[]> | null>(null)
  const pendingResourceReorders = (pendingResourceReordersRef.current ??= new Map())
  const pendingResourceReorderFlushesRef = useRef<Map<string, Promise<void>> | null>(null)
  const pendingResourceReorderFlushes = (pendingResourceReorderFlushesRef.current ??= new Map())
  const refreshResourceHistory = useCallback(
    async (chatId: string) => {
      /** Cancel pre-write reads without rolling back newer optimistic changes. */
      const query = { queryKey: mothershipChatKeys.detail(chatId), exact: true }
      await queryClient.cancelQueries(query, { revert: false })
      queryClient.setQueryData<MothershipChatHistory>(query.queryKey, (current) => {
        const queue = resourcePersistenceQueueRef.current
        if (!current || !queue) return current
        const resources = queue.applyPendingUpdates(chatId, current.resources)
        const pendingOrder = pendingResourceReorders.get(chatId)
        return {
          ...current,
          resources: pendingOrder
            ? (reorderStoredChatResources(resources, pendingOrder, workspaceId) ?? resources)
            : resources,
        }
      })
      void queryClient.invalidateQueries(query)
    },
    [queryClient, workspaceId]
  )
  if (!resourcePersistenceQueueRef.current) {
    resourcePersistenceQueueRef.current = new ResourcePersistenceQueue({
      persist: async (chatId, update) => {
        const { clearViewId, ...resource } = update
        const result = await requestJson(addMothershipChatResourceContract, {
          body: {
            chatId,
            resource,
            ...(clearViewId === true ? { clearViewId: true as const } : {}),
          },
        })
        await refreshResourceHistory(chatId)
        return result
      },
      onError: (error) => {
        logger.warn('Failed to persist resource; will retry on next hydration', error)
      },
      chatWorkspaceId: () => workspaceIdRef.current,
    })
  }
  const resourcePersistenceQueue = resourcePersistenceQueueRef.current

  // Sentinel used while no `chatId` is resolved; `adoptResolvedChatId`
  // migrates this bucket onto the real chatId on first send. Rotated on
  // home reset so a new pending chat starts with an empty bucket.
  const pendingChatKeyRef = useRef<string>(`${PENDING_CHAT_KEY_PREFIX}${generateShortId()}`)
  const pendingDesktopScopeIdRef = useRef(
    desktopChatScopeId(scopeKey, undefined, pendingChatKeyRef.current)
  )
  const initialDesktopScopeId = desktopChatScopeId(
    scopeKey,
    initialChatId,
    pendingChatKeyRef.current
  )
  const desktopScopeIdRef = useRef(initialDesktopScopeId)
  const [desktopScopeId, setDesktopScopeId] = useState(initialDesktopScopeId)
  const nativeActiveTabIds = useNativeActiveTabIds(
    options?.projectsDesktopTabs ? desktopScopeId : null
  )

  const nativeActiveTabIdsRef = useRef(nativeActiveTabIds)
  nativeActiveTabIdsRef.current = nativeActiveTabIds

  // Derived for rendering rather than written back, so nothing the user did not
  // choose ever lands in their selection.
  const effectiveActiveResourceId = useMemo(
    () => resolveEffectiveResourceId(resources, activeResourceId, nativeActiveTabIds),
    [resources, activeResourceId, nativeActiveTabIds]
  )

  /** Keep the requested selection while the resource list is still loading. */
  const activeResourceIdRef = useRef(activeResourceId ?? effectiveActiveResourceId)
  activeResourceIdRef.current = activeResourceId ?? effectiveActiveResourceId
  const selectedResourceIdRef = useRef(activeResourceId)
  selectedResourceIdRef.current = activeResourceId
  const {
    previewSession,
    previewSessionRef,
    previewSessionsRef,
    activePreviewSessionIdRef,
    latestPreviewTargetToolCallIdRef,
    previewActivationOwnerRef,
    completedPreviewResourceHandoffRef,
    shouldAutoActivatePreviewSession,
    applyPreviewSessionUpdate,
    removePreviewSessionImmediate,
    reconcileTerminalPreviewSessions,
    resetEphemeralPreviewState,
    promoteFileResource,
    seedPreviewSessions,
    onPreviewPhase,
  } = useFilePreviewController({
    workspaceId,
    resourcesRef,
    setResources,
    setActiveResourceId,
    activeResourceIdRef,
    onResourceEventRef,
  })

  const upsertChatHistory = useCallback(
    (chatId: string, updater: (current: MothershipChatHistory) => MothershipChatHistory) => {
      queryClient.setQueryData<MothershipChatHistory>(
        mothershipChatKeys.detail(chatId),
        (current) => {
          const base: MothershipChatHistory = current ?? {
            id: chatId,
            title: null,
            messages: [],
            activeStreamId: null,
            resources: resourcesRef.current,
          }
          return updater(base)
        }
      )
    },
    [queryClient]
  )

  const [chatKey, setChatKey] = useState<string>(initialChatId ?? pendingChatKeyRef.current)
  const chatKeyRef = useRef<string>(chatKey)
  chatKeyRef.current = chatKey
  const messageQueue = useMothershipQueueStore(
    (state) => state.queues[chatKey] ?? EMPTY_MESSAGE_QUEUE
  )
  const editingQueuedId = useMothershipQueueStore((state) => state.editing[chatKey] ?? null)
  const [dispatchingHeadId, setDispatchingHeadId] = useState<string | null>(null)
  const queuedMessageDispatchIdsRef = useRef<Set<string> | null>(null)
  const queuedMessageDispatchIds = (queuedMessageDispatchIdsRef.current ??= new Set())
  // Ids the user explicitly removed while a dispatch was in flight — used to
  // suppress the dispatch's failure-restore path, which would otherwise undo
  // the user's removal silently.
  const userRemovedDuringDispatchRef = useRef<Set<string> | null>(null)
  const userRemovedDuringDispatch = (userRemovedDuringDispatchRef.current ??= new Set())
  const queueDispatchActionsRef = useRef<QueueDispatchAction[]>([])
  const queueDispatchTaskRef = useRef<Promise<void> | null>(null)
  const queueDispatchEpochRef = useRef(0)
  const pendingChatAdmissionRef = useRef<PendingChatAdmission | null>(null)
  const hasPendingChatAdmission = useCallback(
    () => pendingChatAdmissionRef.current?.chatKey === chatKeyRef.current,
    []
  )
  const queueDispatchLoopRef = useRef<() => Promise<void>>(async () => {})
  /** Set beside `steerQueuedMessage`: a run's applied steer, and the steers waiting on ended runs. */
  const confirmSteerRef = useRef<(steeringId: string) => void>(() => {})
  const resolvePendingSteersRef = useRef<(chatKey: string) => Promise<void>>(async () => {})
  const enqueueQueueDispatchRef = useRef<(action: QueueDispatchActionInput) => Promise<void>>(
    async () => {}
  )

  const processSSEStreamRef = useRef<
    (
      reader: ReadableStreamDefaultReader<Uint8Array>,
      assistantId: string,
      expectedGen?: number,
      options?: {
        preserveExistingState?: boolean
        resumeCursor?: string
        deferFlushes?: boolean
        suppressedWorkflowToolStartIds?: ReadonlySet<string>
        targetChatId?: string
        shouldContinue?: () => boolean
      }
    ) => Promise<{ sawStreamError: boolean; sawComplete: boolean }>
  >(async () => ({ sawStreamError: false, sawComplete: false }))
  const retryReconnectRef = useRef<(opts: RetryReconnectOptions) => Promise<boolean>>(
    async () => false
  )
  const resolveDetachedChatForStreamRef = useRef<
    (streamId: string, signal?: AbortSignal) => Promise<DetachedChatResolution>
  >(async () => ({ terminal: false }))
  const finalizeRef = useRef<(options?: FinalizeOptions) => void>(() => {})
  const recoveringQueuedSendHandoffRef = useRef<ActiveQueuedSendHandoffRecovery | null>(null)
  const recoverActiveStreamRef = useRef<(reason: ActiveStreamRecoveryReason) => Promise<void>>(
    async () => {}
  )
  const reconnectExhaustedRecheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const abortControllerRef = useRef<AbortController | null>(null)
  const detachedChatResolutionControllersRef = useRef<Set<AbortController> | null>(null)
  const detachedChatResolutionControllers = (detachedChatResolutionControllersRef.current ??=
    new Set())
  const streamReaderRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null)
  const chatIdRef = useRef<string | undefined>(initialChatId)
  /** Cleared on unmount, so late async work cannot act on a surface the user left. */
  const surfaceMountedRef = useRef(true)
  const desktopToolsRef = useRef<DesktopToolSession | null>(null)
  const desktopTools = (desktopToolsRef.current ??= desktopToolSession())
  useEffect(() => {
    surfaceMountedRef.current = true
    return () => {
      surfaceMountedRef.current = false
    }
  }, [])
  /* The new-chat effort pick belongs to this surface, not to one composer: it outlives the swap
     from the empty-state composer to the chat view during a first send, so a withdrawn send
     leaves it in place. It drops when the surface unmounts or switches chats, and when it adopts
     a chat (`adoptResolvedChatId`). */
  useEffect(() => {
    if (initialChatId) return
    return () => useMothershipEffortStore.getState().setNewChatEffort(null)
  }, [initialChatId])
  const tableViewContextsRef = useRef({
    scopeId: desktopScopeId,
    views: new Map<string, MothershipTableViewContext>(),
  })
  if (tableViewContextsRef.current.scopeId !== desktopScopeId) {
    tableViewContextsRef.current = { scopeId: desktopScopeId, views: new Map() }
  }
  for (const tableId of tableViewContextsRef.current.views.keys()) {
    if (!resources.some((resource) => resource.type === 'table' && resource.id === tableId)) {
      tableViewContextsRef.current.views.delete(tableId)
    }
  }
  const setTableViewContext = useCallback(
    (tableId: string, context: MothershipTableViewContext) => {
      if (tableViewContextsRef.current.scopeId !== desktopScopeId) return
      if (
        !resourcesRef.current.some(
          (resource) => resource.type === 'table' && resource.id === tableId
        )
      )
        return
      tableViewContextsRef.current.views.set(tableId, context)
    },
    [desktopScopeId]
  )

  /** Panel/chat selection — drives createNewChat + request chatId; may differ from chatIdRef while a stream is still finishing. */
  const selectedChatIdRef = useRef<string | undefined>(initialChatId)
  selectedChatIdRef.current = initialChatId
  const appliedChatHistoryKeyRef = useRef<string | undefined>(undefined)
  const activeTurnRef = useRef<ActiveTurn | null>(null)
  const pendingUserMsgRef = useRef<PersistedMessage | null>(null)
  const streamIdRef = useRef<string | undefined>(undefined)
  // W3C traceparent from the chat POST response; echoed on
  // abort/stop/confirm/replay so side-channel calls join the same
  // trace instead of becoming disconnected roots.
  const streamTraceparentRef = useRef<string | undefined>(undefined)
  // The `request.id` from the active stream's trace events. Forwarded
  // to /chat/stop so the persisted aborted message carries it (keeps
  // the copy-request-ID button functional after refetch).
  const streamRequestIdRef = useRef<string | undefined>(undefined)
  const locallyTerminalStreamIdRef = useRef<string | undefined>(undefined)
  /** The finished stream whose saved transcript is being waited for, if any. */
  const persistedTurnWaitRef = useRef<{ streamId: string; controller: AbortController } | null>(
    null
  )
  const lastCursorRef = useRef('0')
  const logResyncedStreamIdRef = useRef<string | null>(null)
  const activeStreamReturnRecoveryRef = useRef<ActiveStreamRecovery | null>(null)
  const sendingRef = useRef(false)
  /** Sends between their start and their end, so one that fails early leaves another's turn alone. */
  const inFlightSendsRef = useRef<Set<symbol> | null>(null)
  const inFlightSends = (inFlightSendsRef.current ??= new Set())
  const streamGenRef = useRef(0)
  const resourceActivityTrackerRef = useRef<ResourceActivityTracker | null>(null)
  const streamingContentRef = useRef('')
  const streamingBlocksRef = useRef<ContentBlock[]>([])
  const handledClientWorkflowToolIdsRef = useRef<Set<string> | null>(null)
  const handledClientWorkflowToolIds = (handledClientWorkflowToolIdsRef.current ??= new Set())
  const handledClientLocalFilesystemToolIdsRef = useRef<Set<string> | null>(null)
  const handledClientLocalFilesystemToolIds = (handledClientLocalFilesystemToolIdsRef.current ??=
    new Set())
  const recoveringClientWorkflowToolIdsRef = useRef<Set<string> | null>(null)
  const recoveringClientWorkflowToolIds = (recoveringClientWorkflowToolIdsRef.current ??= new Set())
  const isHomePage = pathname.endsWith('/home')

  const setTransportIdle = useCallback(() => {
    sendingRef.current = false
    setIsSending(false)
  }, [])

  const setTransportStreaming = useCallback(() => {
    sendingRef.current = true
    setIsSending(true)
  }, [])

  const cancelReconnectRecheck = useCallback(() => {
    if (!reconnectExhaustedRecheckTimerRef.current) return
    clearTimeout(reconnectExhaustedRecheckTimerRef.current)
    reconnectExhaustedRecheckTimerRef.current = null
  }, [])

  const cancelActiveStreamRecovery = useCallback(() => {
    cancelReconnectRecheck()
    const recovery = activeStreamReturnRecoveryRef.current
    if (!recovery) return
    recovery.controller.abort('superseded_recovery')
    activeStreamReturnRecoveryRef.current = null
  }, [cancelReconnectRecheck])

  const cancelActiveStreamReader = useCallback(() => {
    const reader = streamReaderRef.current
    streamReaderRef.current = null
    void reader?.cancel().catch((error) => {
      logger.warn('Failed to cancel detached stream reader', {
        error: toError(error).message,
      })
    })
  }, [])

  /**
   * Leaves the running turn's connection without stopping the turn on the server. A send still
   * waiting on its POST keeps its request, whose answer decides whether it got in.
   */
  const detachStreamConnection = useCallback((reason: string) => {
    const controller = abortControllerRef.current
    abortControllerRef.current = null
    if (controller && controller !== pendingChatAdmissionRef.current?.controller) {
      controller.abort(reason)
    }
  }, [])

  const resetStreamingBuffers = useCallback(() => {
    streamingContentRef.current = ''
    streamingBlocksRef.current = []
  }, [])

  const applyReconnectReplaySelection = useCallback(
    (streamId: string, afterCursor: string): ReconnectReplaySelection => {
      const selection = selectReconnectReplayState({
        afterCursor,
        currentContent: streamingContentRef.current,
        currentBlocks: streamingBlocksRef.current,
      })

      // A reset replays from cursor 0 into a fresh model that never reads
      // these refs — keep the previous snapshot visible (and stop-persistable)
      // until the replay's terminal flush overwrites it, instead of collapsing
      // the rendered message to empty.
      lastCursorRef.current = selection.afterCursor

      if (selection.afterCursor === '0' && afterCursor !== '0') {
        logger.info('Resetting stream replay cursor after reconnect state mismatch', {
          streamId,
          previousCursor: afterCursor,
        })
      }

      return selection
    },
    []
  )

  /**
   * Records the turn this view attached to, so a refresh of the transcript cannot drop its live
   * reply, as a turn sent from here is recorded when it is sent.
   */
  const attachActiveTurn = useCallback(
    (history: MothershipChatHistory | undefined, streamId: string) => {
      const owner = history?.messages.find(
        (message) => message.role === 'user' && message.id === streamId
      )
      activeTurnRef.current = owner
        ? {
            userMessageId: streamId,
            assistantMessageId: getLiveAssistantMessageId(streamId),
            optimisticUserMessage: toDisplayMessage(owner),
            optimisticAssistantMessage: {
              id: getLiveAssistantMessageId(streamId),
              streamId,
              role: 'assistant',
              content: '',
              contentBlocks: [],
            },
            pendingChatKey: pendingChatKeyRef.current,
            desktopScopeId: desktopScopeIdRef.current,
          }
        : null
    },
    []
  )

  /** The live turn as it stands, kept on screen until the server's transcript holds it. */
  const snapshotLiveTurn = useCallback(
    (chatId: string, streamId: string): CompletedTurn | null => {
      const cached = queryClient.getQueryData<MothershipChatHistory>(
        mothershipChatKeys.detail(chatId)
      )?.messages
      const userMessage =
        pendingUserMsgRef.current?.id === streamId
          ? pendingUserMsgRef.current
          : cached?.find((message) => message.role === 'user' && message.id === streamId)
      if (!userMessage) return null
      if (!streamingContentRef.current && streamingBlocksRef.current.length === 0) {
        /** Nothing has streamed since the turn was re-attached, so the reply on screen is the read one. */
        const shown = cached?.find(
          (message) =>
            message.role === 'assistant' &&
            message.streamId === streamId &&
            Boolean(message.content || message.contentBlocks?.length)
        )
        return shown ? { chatId, userMessage, assistantMessage: shown } : null
      }
      return {
        chatId,
        userMessage,
        assistantMessage: buildAssistantSnapshotMessage({
          id: getLiveAssistantMessageId(streamId),
          streamId,
          content: streamingContentRef.current,
          contentBlocks: streamingBlocksRef.current,
          ...(streamRequestIdRef.current ? { requestId: streamRequestIdRef.current } : {}),
        }),
      }
    },
    [queryClient]
  )

  const clearActiveTurn = useCallback(() => {
    activeTurnRef.current = null
    pendingUserMsgRef.current = null
    streamIdRef.current = undefined
    streamRequestIdRef.current = undefined
    streamTraceparentRef.current = undefined
    setCurrentChatTraceparent(undefined)
    lastCursorRef.current = '0'
    resetStreamingBuffers()
  }, [resetStreamingBuffers])

  const resetHomeChatState = useCallback(() => {
    const abandonedDesktopScopeId = desktopScopeIdRef.current
    cancelActiveStreamRecovery()
    streamGenRef.current++
    cancelActiveStreamReader()
    chatIdRef.current = undefined
    lastCursorRef.current = '0'
    locallyTerminalStreamIdRef.current = undefined
    updateCompletedTurn(null)
    clearActiveTurn()
    setResolvedChatId(undefined)
    appliedChatHistoryKeyRef.current = undefined
    detachStreamConnection('detach:new_chat')
    setPendingMessages([])
    setError(null)
    setTransportIdle()
    setResources([])
    setActiveResourceId(null)
    // Pending view pins belong to the chat whose stream issued them.
    useTableViewPinStore.getState().reset()
    undisplayableResourcesRef.current = []
    resetEphemeralPreviewState()
    // Editing binds to this hook's composer — release it before rotating chatKey.
    useMothershipQueueStore.getState().setEditing(chatKeyRef.current, null)
    pendingChatKeyRef.current = `${PENDING_CHAT_KEY_PREFIX}${generateShortId()}`
    chatKeyRef.current = pendingChatKeyRef.current
    setChatKey(pendingChatKeyRef.current)
    clearQueueDispatchState()
    const pendingDesktopScopeId = desktopChatScopeId(scopeKey, undefined, pendingChatKeyRef.current)
    pendingDesktopScopeIdRef.current = pendingDesktopScopeId
    desktopScopeIdRef.current = pendingDesktopScopeId
    setDesktopScopeId(pendingDesktopScopeId)
    transitionDesktopScopes(abandonedDesktopScopeId, pendingDesktopScopeId)
  }, [
    cancelActiveStreamRecovery,
    cancelActiveStreamReader,
    clearActiveTurn,
    detachStreamConnection,
    updateCompletedTurn,
    clearQueueDispatchState,
    resetEphemeralPreviewState,
    setTransportIdle,
    workspaceId,
    organizationId,
    scopeKey,
  ])

  const flushPendingResourceReorder = useCallback(
    (chatId: string): Promise<void> => {
      const activeFlush = pendingResourceReorderFlushes.get(chatId)
      if (activeFlush) return activeFlush

      const flush = async () => {
        while (true) {
          const pendingOrder = pendingResourceReorders.get(chatId)
          if (!pendingOrder) return
          if (resourcePersistenceQueue.hasPendingIdentityChanges(chatId)) return

          const inFlightWrites = resourcePersistenceQueue.getInFlightWrites(chatId)
          if (inFlightWrites.length > 0) {
            await Promise.allSettled(inFlightWrites)
            continue
          }

          if (pendingOrder.length === 0) {
            pendingResourceReorders.delete(chatId)
            return
          }
          try {
            await requestJson(reorderMothershipChatResourcesContract, {
              body: { chatId, resources: pendingOrder },
            })
            await refreshResourceHistory(chatId)
            if (pendingResourceReorders.get(chatId) === pendingOrder) {
              pendingResourceReorders.delete(chatId)
            }
          } catch (error) {
            // 400 is the server rejecting the body's identity set — a tab was
            // closed after this order was captured. Replaying it verbatim can
            // only fail again, so drop it and let the next reorder or hydration
            // re-establish the order. Everything else (offline, 401, 5xx) is
            // transient and keeps the body for the next retry.
            const unsatisfiable = isApiClientError(error) && error.status === 400
            if (unsatisfiable && pendingResourceReorders.get(chatId) === pendingOrder) {
              pendingResourceReorders.delete(chatId)
            }
            logger.warn(
              unsatisfiable
                ? 'Discarded a resource reorder the server rejected'
                : 'Failed to persist resource reorder; will retry on next hydration',
              error
            )
            return
          }
        }
      }
      const tracked = flush().finally(() => {
        if (pendingResourceReorderFlushes.get(chatId) === tracked) {
          pendingResourceReorderFlushes.delete(chatId)
        }
      })
      pendingResourceReorderFlushes.set(chatId, tracked)
      return tracked
    },
    [refreshResourceHistory, resourcePersistenceQueue]
  )

  const flushPendingResources = useCallback(
    async (chatId: string, sourceScopeId: string = chatId) => {
      if (resourcePersistenceQueue.getPendingResourceKeys(sourceScopeId).size > 0) {
        await resourcePersistenceQueue.flush(chatId, sourceScopeId)
      }
      await flushPendingResourceReorder(chatId)
    },
    [flushPendingResourceReorder, resourcePersistenceQueue]
  )

  const adoptResolvedChatId = useCallback(
    (chatId: string, options?: { replaceHomeHistory?: boolean; invalidateList?: boolean }) => {
      const selectedChatId = selectedChatIdRef.current
      const wasPending = !chatIdRef.current
      const activeTurn = activeTurnRef.current
      const pendingDesktopScopeId =
        wasPending && activeTurn && isPendingDesktopScopeId(activeTurn.desktopScopeId)
          ? activeTurn.desktopScopeId
          : pendingDesktopScopeIdRef.current
      const pendingChatKey =
        wasPending && activeTurn?.pendingChatKey.startsWith(PENDING_CHAT_KEY_PREFIX)
          ? activeTurn.pendingChatKey
          : pendingChatKeyRef.current
      chatIdRef.current = chatId
      const resolvedDesktopScopeId = desktopChatScopeId(scopeKey, chatId)
      if (wasPending) {
        // Leaving the new chat. An admitted send has already moved the pick onto its chat; any
        // other way out (a Stop before admission, a recovered handoff) must not carry it into
        // the next new chat.
        useMothershipEffortStore.getState().setNewChatEffort(null)
      }
      const activeActivityTracker = resourceActivityTrackerRef.current
      if (activeActivityTracker?.generation === streamGenRef.current) {
        if (wasPending) {
          // Do not switch writes to the durable bucket until its async native
          // + renderer migration has completed; pre-populating it makes the
          // scoped-store migration treat the destination as conflicting.
          activeActivityTracker.scopeIds.add(resolvedDesktopScopeId)
        } else {
          captureResourceActivityScope(activeActivityTracker, resolvedDesktopScopeId)
        }
      }
      const migrateDesktopResources = wasPending
        ? migrateDesktopChatScopes(pendingDesktopScopeId, resolvedDesktopScopeId)
        : Promise.resolve()
      void migrateDesktopResources
        .then(() => {
          if (
            wasPending &&
            activeActivityTracker?.generation === streamGenRef.current &&
            resourceActivityTrackerRef.current === activeActivityTracker
          ) {
            captureResourceActivityScope(activeActivityTracker, resolvedDesktopScopeId)
          }
          // Migration crosses IPC. The user can select another chat while it
          // is in flight, so re-read the live selection before activating;
          // the value captured above is only valid for the synchronous state
          // updates in this call.
          const currentSelectedChatId = selectedChatIdRef.current
          if (!currentSelectedChatId || currentSelectedChatId === chatId) {
            desktopScopeIdRef.current = resolvedDesktopScopeId
            setDesktopScopeId(resolvedDesktopScopeId)
            return activateDesktopChatScopes(resolvedDesktopScopeId)
          }
        })
        .catch(() => {})
      // Migrate from the pending sentinel (not chatKeyRef — user may have
      // navigated to a different chat mid-stream, and we mustn't steal it).
      if (wasPending && pendingChatKey !== chatId) {
        useMothershipQueueStore.getState().migrate(pendingChatKey, chatId)
      }
      // Only rebind chatKey if the user is still viewing the resolved chat.
      const stillViewingResolvedChat = !selectedChatId || selectedChatId === chatId
      if (stillViewingResolvedChat && chatKeyRef.current !== chatId) {
        chatKeyRef.current = chatId
        setChatKey(chatId)
      }
      if (!selectedChatId || selectedChatId === chatId) {
        setResolvedChatId(chatId)
      }
      if (
        options?.replaceHomeHistory &&
        surfaceMountedRef.current &&
        !selectedChatId &&
        !workflowIdRef.current &&
        typeof window !== 'undefined'
      ) {
        if (onChatIdResolvedRef.current) {
          onChatIdResolvedRef.current(chatId)
        } else {
          window.history.replaceState(
            null,
            '',
            chatUrl(
              organizationId ? { organizationId } : workspaceId!,
              chatId,
              requestModeRef.current
            )
          )
        }
      }
      if (options?.invalidateList) {
        refreshMothershipChatLists(queryClient, organizationId ? { organizationId } : workspaceId)
      }
      flushPendingResources(chatId, pendingChatKey)
    },
    [flushPendingResources, queryClient, workspaceId, organizationId, scopeKey]
  )

  const chatHistoryQuery = useMothershipChatHistory(resolvedChatId)
  const chatHistory = readableData(chatHistoryQuery)
  const isChatHistoryPending = chatHistoryQuery.isPending
  const isChatHistoryBlocked = isBlockingQueryError(chatHistoryQuery)
  const isChatUnavailable = isChatHistoryBlocked && isRefusedReadError(chatHistoryQuery.error)
  const isChatHistoryLoadError = isChatHistoryBlocked && !isChatUnavailable
  const isChatHistoryFetching = chatHistoryQuery.isFetching
  const refetchChatHistory = chatHistoryQuery.refetch
  useMothershipChatOlderMessages(resolvedChatId, chatHistory)
  const requestModeRef = useRef<ChatRequestMode>(
    options?.requestMode ?? (organizationId ? 'assistant' : 'agent')
  )
  requestModeRef.current =
    options?.requestMode ?? chatHistory?.mode ?? (organizationId ? 'assistant' : 'agent')
  const pendingTurn =
    chatHistory?.id === (initialChatId ?? chatIdRef.current) ? activeTurnRef.current : null
  const liveContent = streamingContentRef.current
  const liveBlocks = streamingBlocksRef.current
  const messages = useMemo(() => {
    const historyMessages =
      chatHistory && completedTurn?.chatId === chatHistory.id
        ? retainCompletedTurn(chatHistory.messages, completedTurn)
        : chatHistory?.messages
    let source = historyMessages?.map(toDisplayMessage) ?? [...pendingMessages]
    /** History reads can lag the live turn; retain both its owner and current response. */
    if (pendingTurn && !source.some((message) => message.id === pendingTurn.userMessageId)) {
      const assistantIndex = source.findIndex(
        (message) => message.id === pendingTurn.assistantMessageId
      )
      source.splice(
        assistantIndex < 0 ? source.length : assistantIndex,
        0,
        pendingTurn.optimisticUserMessage
      )
    }
    /** A steer waiting on its run shows in that turn, after its message, until the transcript holds its row. */
    for (const queued of messageQueue) {
      if (!queued.steeredInto || !queued.steeringId) continue
      source = withSteer(source, {
        id: queued.steeringId,
        streamId: queued.steeredInto,
        role: 'user',
        content: queued.content,
      })
    }
    if (pendingTurn) {
      const ownerIndex = source.findIndex((message) => message.id === pendingTurn.userMessageId)
      /** The reply follows the turn's own message and any message steered into it. */
      let replyIndex = ownerIndex + 1
      while (
        source[replyIndex]?.role === 'user' &&
        source[replyIndex].streamId === pendingTurn.userMessageId
      )
        replyIndex++
      const assistant = source[replyIndex]
      const liveAssistant = {
        ...pendingTurn.optimisticAssistantMessage,
        content: liveContent,
        contentBlocks: liveBlocks,
      }
      const hasLiveOutput = Boolean(liveContent) || liveBlocks.length > 0
      if (assistant?.id === pendingTurn.assistantMessageId) {
        /** A turn just attached to has replayed nothing yet; the reply already read stands in. */
        if (hasLiveOutput) source[replyIndex] = { ...assistant, ...liveAssistant }
      } else if (assistant?.role !== 'assistant') {
        source.splice(replyIndex, 0, liveAssistant)
      }
    }
    return source.map((m) => restoreRevealedSimKeysForMessage(m, revealedSimKeys))
  }, [
    chatHistory,
    pendingMessages,
    pendingTurn,
    liveContent,
    liveBlocks,
    completedTurn,
    messageQueue,
  ])
  const addResource = useCallback(
    (resourceUpdate: MothershipResourceUpdate): boolean => {
      // The single fan-in for tab creation, so the invariant lives here.
      if (!isAddressableResource(resourceUpdate)) {
        logger.warn('Ignored a resource with no id', {
          type: resourceUpdate.type,
          title: resourceUpdate.title,
        })
        return false
      }
      const keyOf = chatResourceKeyFor(workspaceId)
      const existing = resourcesRef.current.find((r) => keyOf(r) === keyOf(resourceUpdate))
      const resource = mergeChatResource(existing, resourceUpdate)
      const persistChatId = chatIdRef.current ?? selectedChatIdRef.current
      if (persistChatId && !isEphemeralResource(resource)) {
        queryClient.setQueryData<MothershipChatHistory>(
          mothershipChatKeys.detail(persistChatId),
          (current) => {
            if (!current) return current
            const cached = current.resources.find((item) => keyOf(item) === keyOf(resource))
            const merged = mergeChatResource(cached, resourceUpdate)
            if (cached === merged) return current
            return {
              ...current,
              resources: cached
                ? current.resources.map((item) => (keyOf(item) === keyOf(resource) ? merged : item))
                : [...current.resources, merged],
            }
          }
        )
      }
      if (existing && resource === existing && resourceUpdate.clearViewId !== true) {
        return false
      }

      setResources((prev) => {
        const current = prev.find((r) => keyOf(r) === keyOf(resource))
        if (!current) return [...prev, resource]
        const merged = mergeChatResource(current, resourceUpdate)
        return merged === current
          ? prev
          : prev.map((r) => (keyOf(r) === keyOf(resource) ? merged : r))
      })
      // Synthetic result/preview panels are in-memory only. The browser tab
      // metadata is persisted even though its live page remains desktop-owned.
      if (isEphemeralResource(resource)) {
        return true
      }

      const persistenceScopeId = persistChatId ?? pendingChatKeyRef.current
      resourcePersistenceQueue.enqueue(resourceUpdate, persistChatId, persistenceScopeId, existing)
      return existing === undefined
    },
    [queryClient, resourcePersistenceQueue, workspaceId]
  )

  const removeResource = useCallback(
    (address: ChatResourceAddress) => {
      const keyOf = chatResourceKeyFor(workspaceId)
      const removedKey = keyOf(address)
      const matches = (resource: MothershipResource) => keyOf(resource) === removedKey
      const existing = resourcesRef.current.find(matches)
      // The open tab's own address, so a caller that only knows `type` and `id` still removes,
      // un-queues, and deletes the tab exactly as it was stored.
      const removed: ChatResourceAddress = existing ?? address
      const { type, id, workspaceId: resourceWorkspaceId, owner } = removed
      if (type === 'table') tableViewContextsRef.current.views.delete(id)
      setResources((prev) => prev.filter((r) => !matches(r)))
      const removedSelectionId = getChatResourceSelectionId(removed)
      setActiveResourceId((prev) => (prev === removedSelectionId ? null : prev))

      // Ephemeral panels were never persisted; nothing to delete server-side.
      if (isEphemeralResource(removed)) return

      const persistChatId = chatIdRef.current ?? selectedChatIdRef.current
      const persistenceScopeId = persistChatId ?? pendingChatKeyRef.current
      if (persistChatId) {
        queryClient.setQueryData<MothershipChatHistory>(
          mothershipChatKeys.detail(persistChatId),
          (current) =>
            current && { ...current, resources: current.resources.filter((r) => !matches(r)) }
        )
      }
      const {
        inFlight: inFlightAdd,
        scheduleDelete,
        wasPending,
        wasPersisted,
      } = resourcePersistenceQueue.remove(
        removed,
        persistenceScopeId,
        Boolean(existing && persistChatId)
      )
      if (wasPending && !inFlightAdd && !wasPersisted) return

      if (!persistChatId) return
      scheduleDelete(persistChatId, async () => {
        const result = await requestJson(removeMothershipChatResourceContract, {
          body: {
            chatId: persistChatId,
            resourceType: type,
            resourceId: id,
            workspaceId: resourceWorkspaceId,
            owner,
          },
        })
        await refreshResourceHistory(persistChatId)
        return result
      })
    },
    [queryClient, refreshResourceHistory, resourcePersistenceQueue, workspaceId]
  )

  const discardPendingResourceUpsert = useCallback(
    (address: ChatResourceAddress) => {
      // An add queued before the chat id resolved stays in the provisional
      // bucket until a flush adopts it, so both scopes may hold it.
      const scopes = new Set([
        chatIdRef.current ?? selectedChatIdRef.current,
        pendingChatKeyRef.current,
      ])
      for (const scopeId of scopes) {
        if (scopeId) resourcePersistenceQueue.discardUpsert(address, scopeId)
      }
    },
    [resourcePersistenceQueue]
  )

  /**
   * Drops hydrated workflow tabs whose workflow no longer exists, so an old
   * chat cannot resurrect a deleted workflow. The workspace list is the fast
   * existence check; missing entries need an authorized detail read because a
   * personal delegation can also address another workspace. Persisted chat
   * resources alone never seed the sidebar. Confirmed 404s also remove the
   * resource from the stored chat so the tab stays gone next open.
   */
  const reconcileHydratedWorkflowResources = useCallback(
    async (chatId: string, workflowResources: MothershipResource[]) => {
      const byWorkspace = new Map<string, MothershipResource[]>()
      for (const resource of workflowResources) {
        const target = resource.workspaceId ?? workspaceId
        if (target) byWorkspace.set(target, [...(byWorkspace.get(target) ?? []), resource])
      }
      await Promise.all(
        [...byWorkspace].map(async ([targetWorkspaceId, scopedResources]) => {
          let existing: WorkflowMetadata[]
          try {
            existing = await getQueryClient().fetchQuery(
              getWorkflowListQueryOptions(targetWorkspaceId)
            )
          } catch {
            // Existence is unknowable right now; keep the tabs rather than delete
            // resources on a network failure. The next hydration retries.
            return
          }
          const missing = selectDeletedWorkflowResources(
            scopedResources,
            new Set(existing.map((workflow) => workflow.id)),
            getWorkflows(targetWorkspaceId)
          )
          for (const resource of missing) {
            if ((chatIdRef.current ?? selectedChatIdRef.current) !== chatId) return
            /** Personal delegation can read another workspace; absence from this list is not deletion. */
            try {
              await getQueryClient().fetchQuery({
                queryKey: workflowKeys.state(resource.id),
                queryFn: ({ signal }) => fetchWorkflowEnvelope(resource.id, signal),
                staleTime: 0,
              })
            } catch (error) {
              if (
                isApiClientError(error) &&
                error.status === 404 &&
                (chatIdRef.current ?? selectedChatIdRef.current) === chatId
              )
                removeResource(resource)
            }
          }
        })
      )
    },
    [workspaceId, organizationId, scopeKey, removeResource]
  )

  const reorderResources = useCallback(
    (newOrder: MothershipResource[]) => {
      setResources(newOrder)
      const persistChatId = chatIdRef.current ?? selectedChatIdRef.current
      if (!persistChatId) return
      const persistableResources = [
        ...newOrder.filter((resource) => !isEphemeralResource(resource)),
        ...undisplayableResourcesRef.current,
      ]
      pendingResourceReorders.set(persistChatId, persistableResources)
      void flushPendingResourceReorder(persistChatId)
    },
    [flushPendingResourceReorder]
  )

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
    [addResource, workspaceId, organizationId, scopeKey]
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
    [ensureWorkflowToolResource]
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
    [workspaceId, organizationId, scopeKey]
  )

  const getResourceActivityTracker = useCallback(
    (generation: number, targetChatId?: string) => {
      let tracker = resourceActivityTrackerRef.current
      if (!tracker || tracker.generation !== generation) {
        const isCurrentGeneration = generation === streamGenRef.current
        tracker = createResourceActivityTracker(
          generation,
          [activeTurnRef.current?.desktopScopeId ?? desktopScopeIdRef.current],
          {
            captureExisting: isCurrentGeneration,
          }
        )
        if (isCurrentGeneration) {
          resourceActivityTrackerRef.current = tracker
        }
      }
      if (targetChatId) {
        const targetScopeId = desktopChatScopeId(scopeKey, targetChatId)
        if (
          tracker.generation === streamGenRef.current &&
          resourceActivityTrackerRef.current === tracker
        ) {
          captureResourceActivityScope(tracker, targetScopeId)
        } else {
          tracker.scopeIds.add(targetScopeId)
          tracker.currentScopeId = targetScopeId
        }
      }
      return tracker
    },
    [workspaceId, organizationId, scopeKey]
  )

  const clearResourceActivity = useCallback(
    (tracker: ResourceActivityTracker, captureCurrentScope: boolean) => {
      const isCurrentBoundary =
        captureCurrentScope &&
        tracker.generation === streamGenRef.current &&
        resourceActivityTrackerRef.current === tracker
      if (isCurrentBoundary) {
        captureResourceActivityScope(tracker, desktopScopeIdRef.current)
        if (chatIdRef.current) {
          captureResourceActivityScope(tracker, desktopChatScopeId(scopeKey, chatIdRef.current))
        }
      }
      const currentTracker = resourceActivityTrackerRef.current
      if (!isCurrentBoundary && currentTracker && currentTracker !== tracker) {
        excludeActivityOwnedBy(tracker, currentTracker)
      }
      if (isCurrentBoundary) {
        // The native tool may outlive an SSE reader or its AbortController.
        // Fire cancellation without delaying the stream boundary below.
        void cancelActiveBrowserTools(new Set(tracker.scopeIds))
      }
      clearTrackedResourceActivity(tracker, { hardResetActivity: isCurrentBoundary })
      if (resourceActivityTrackerRef.current === tracker) {
        resourceActivityTrackerRef.current = null
      }
    },
    [workspaceId, organizationId, scopeKey]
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
    [ensureWorkflowToolResource, startClientWorkflowTool]
  )

  useEffect(() => {
    const previousDesktopScopeId = desktopScopeIdRef.current
    const canDiscardPreviousPendingScope = !sendingRef.current
    const streamOwnerId = chatIdRef.current
    const pendingTurn = activeTurnRef.current
    const pendingStreamId = streamIdRef.current ?? pendingTurn?.userMessageId
    const pendingResourceScopeId =
      streamOwnerId ?? pendingTurn?.pendingChatKey ?? pendingChatKeyRef.current
    const navigatedToDifferentChat =
      sendingRef.current &&
      initialChatId !== streamOwnerId &&
      (initialChatId !== undefined || streamOwnerId !== undefined)
    if (sendingRef.current) {
      if (navigatedToDifferentChat) {
        const abandonedChatId = streamOwnerId
        if (
          !abandonedChatId &&
          pendingStreamId &&
          isPendingDesktopScopeId(previousDesktopScopeId)
        ) {
          const pendingChatKey = pendingTurn?.pendingChatKey
          // The selected task changes before a brand-new stream necessarily
          // emits its chat id. Keep resolving that detached stream in the
          // background so its native resources are re-keyed onto the server
          // chat even though this reader is intentionally being cancelled.
          const detachedResolutionController = new AbortController()
          detachedChatResolutionControllers.add(detachedResolutionController)
          void (async () => {
            const resolution = await waitForDetachedChatResolution(
              () =>
                resolveDetachedChatForStreamRef.current(
                  pendingStreamId,
                  detachedResolutionController.signal
                ),
              detachedResolutionController.signal
            )
            const resolvedChatId = resolution.chatId
            if (!resolvedChatId) {
              await discardDesktopChatScopes(previousDesktopScopeId)
              logger.warn(
                'Detached stream ended without a chat id; discarded provisional resources',
                {
                  streamId: pendingStreamId,
                }
              )
              return
            }

            await migrateDesktopChatScopes(previousDesktopScopeId, resolvedChatId)
            if (pendingChatKey) {
              useMothershipQueueStore.getState().migrate(pendingChatKey, resolvedChatId)
            }
            await resourcePersistenceQueue.flush(resolvedChatId, pendingResourceScopeId)
            queryClient.invalidateQueries({
              queryKey: mothershipChatKeys.detail(resolvedChatId),
            })
            refreshMothershipChatLists(
              queryClient,
              organizationId ? { organizationId } : workspaceId
            )
          })()
            .catch((error) => {
              if (detachedResolutionController.signal.aborted) return
              logger.warn('Failed to attach provisional desktop resources to detached chat', {
                streamId: pendingStreamId,
                error: toError(error).message,
              })
            })
            .finally(() => {
              detachedChatResolutionControllers.delete(detachedResolutionController)
            })
        }
        // Detach the current UI from the old stream without cancelling it on the server.
        // Reopening that chat later will reconnect through the existing chatHistory flow.
        cancelActiveStreamRecovery()
        streamGenRef.current++
        cancelActiveStreamReader()
        detachStreamConnection('detach:chat_switch')
        clearActiveTurn()
        setTransportIdle()
        if (abandonedChatId) {
          queryClient.invalidateQueries({ queryKey: mothershipChatKeys.detail(abandonedChatId) })
        }
      } else {
        setResolvedChatId(initialChatId)
        return
      }
    }
    cancelActiveStreamRecovery()
    cancelActiveStreamReader()
    chatIdRef.current = initialChatId
    lastCursorRef.current = '0'
    locallyTerminalStreamIdRef.current = undefined
    updateCompletedTurn(null)
    clearActiveTurn()
    setResolvedChatId(initialChatId)
    appliedChatHistoryKeyRef.current = undefined
    setPendingMessages([])
    setError(null)
    setTransportIdle()
    setResources([])
    /** A controlled selection belongs to the destination URL, including on first mount. */
    if (!options?.activeResourceState && initialChatId !== streamOwnerId) {
      setActiveResourceId(null)
    }
    useTableViewPinStore.getState().reset()
    resetEphemeralPreviewState()
    // Rotate the bucket key; the previous chat's queue stays in the store.
    // Release editing on the chat we're leaving (composer-scoped).
    if (chatKeyRef.current !== (initialChatId ?? '')) {
      useMothershipQueueStore.getState().setEditing(chatKeyRef.current, null)
    }
    if (initialChatId) {
      if (chatKeyRef.current !== initialChatId) {
        chatKeyRef.current = initialChatId
        setChatKey(initialChatId)
      }
    } else {
      pendingChatKeyRef.current = `${PENDING_CHAT_KEY_PREFIX}${generateShortId()}`
      chatKeyRef.current = pendingChatKeyRef.current
      setChatKey(pendingChatKeyRef.current)
    }
    clearQueueDispatchState()
    const nextDesktopScopeId = desktopChatScopeId(
      scopeKey,
      initialChatId,
      pendingChatKeyRef.current
    )
    if (!initialChatId) pendingDesktopScopeIdRef.current = nextDesktopScopeId
    desktopScopeIdRef.current = nextDesktopScopeId
    setDesktopScopeId(nextDesktopScopeId)
    transitionDesktopScopes(
      previousDesktopScopeId,
      nextDesktopScopeId,
      canDiscardPreviousPendingScope
    )
  }, [
    initialChatId,
    queryClient,
    resetEphemeralPreviewState,
    clearQueueDispatchState,
    clearActiveTurn,
    updateCompletedTurn,
    setTransportIdle,
    cancelActiveStreamRecovery,
    cancelActiveStreamReader,
    detachStreamConnection,
    workspaceId,
    organizationId,
    scopeKey,
  ])

  useEffect(() => {
    if (requestModeRef.current === 'assistant') return
    initBrowserAgentTransport()
    initTerminalTransport()
    void activateDesktopChatScopes(desktopScopeIdRef.current).catch(() => {})
  }, [organizationId, chatHistory?.mode, options?.requestMode])

  useEffect(() => {
    if (workflowIdRef.current) return
    if (!isHomePage || !chatIdRef.current) return
    resetHomeChatState()
  }, [isHomePage, resetHomeChatState])

  /**
   * A history read can lag a completed stream, including returning an older
   * transcript with a newly cleared stream marker. Retain the completed output
   * until its durable assistant is present. The first pass joins finalize's read;
   * later passes poll stream status before re-reading the transcript. The bounded
   * wait ends when this surface sends again, changes chats, or unmounts.
   */
  const awaitPersistedTurn = useCallback(
    async (chatId: string, streamId: string, expectsAssistant: boolean) => {
      if (persistedTurnWaitRef.current?.streamId === streamId) return
      persistedTurnWaitRef.current?.controller.abort('superseded:persisted_turn_wait')
      const wait = { streamId, controller: new AbortController() }
      persistedTurnWaitRef.current = wait
      const deadline = Date.now() + PERSISTED_TURN_WAIT_MS
      const isStillWaiting = () =>
        !wait.controller.signal.aborted &&
        surfaceMountedRef.current &&
        locallyTerminalStreamIdRef.current === streamId &&
        chatIdRef.current === chatId
      try {
        for (let attempt = 0; Date.now() < deadline; attempt++) {
          if (attempt > 0) {
            await sleep(
              backoffWithJitter(attempt, null, {
                baseMs: PERSISTED_TURN_REFETCH_BASE_MS,
                maxMs: PERSISTED_TURN_REFETCH_MAX_DELAY_MS,
              })
            )
            if (!isStillWaiting()) return
            const activeStreamId = await fetchMothershipChatActiveStreamId(
              chatId,
              wait.controller.signal
            ).catch(() => undefined)
            if (activeStreamId === streamId) continue
          }
          if (!isStillWaiting()) return
          await queryClient.refetchQueries(
            { queryKey: mothershipChatKeys.detail(chatId), exact: true },
            { cancelRefetch: false }
          )
          const history = queryClient.getQueryData<MothershipChatHistory>(
            mothershipChatKeys.detail(chatId)
          )
          if (
            history &&
            (hasTerminalPersistedAssistantForStream(
              history.messages,
              streamId,
              getLiveAssistantMessageId(streamId)
            ) ||
              (!expectsAssistant && history.activeStreamId !== streamId))
          ) {
            if (completedTurnRef.current?.userMessage.id === streamId) {
              updateCompletedTurn(null)
            }
            return
          }
        }
      } finally {
        if (persistedTurnWaitRef.current === wait) persistedTurnWaitRef.current = null
      }
    },
    [queryClient, updateCompletedTurn]
  )

  useEffect(() => {
    if (!chatHistory) return

    const hydrationKey = buildChatHistoryHydrationKey(chatHistory)
    if (appliedChatHistoryKeyRef.current === hydrationKey) return

    const activeStreamId = chatHistory.activeStreamId
    appliedChatHistoryKeyRef.current = hydrationKey
    const mappedMessages = chatHistory.messages.map(toDisplayMessage)
    const shouldReconnectActiveStream =
      Boolean(activeStreamId) &&
      !sendingRef.current &&
      activeStreamId !== locallyTerminalStreamIdRef.current &&
      !isTerminalStreamStatus(chatHistory.streamSnapshot?.status)

    if (
      !sendingRef.current &&
      (!activeStreamId || isTerminalStreamStatus(chatHistory.streamSnapshot?.status))
    ) {
      const hydratedScopeId = desktopChatScopeId(scopeKey, chatHistory.id)
      clearResourceActivityScope(hydratedScopeId)
      void cancelActiveBrowserTools([hydratedScopeId])
    }

    const terminalStreamId = locallyTerminalStreamIdRef.current
    const completed = completedTurnRef.current
    const terminalAssistantPersisted =
      terminalStreamId &&
      hasTerminalPersistedAssistantForStream(
        chatHistory.messages,
        terminalStreamId,
        getLiveAssistantMessageId(terminalStreamId)
      )
    if (
      terminalStreamId &&
      (terminalAssistantPersisted ||
        (!activeStreamId && completed?.userMessage.id !== terminalStreamId))
    ) {
      locallyTerminalStreamIdRef.current = undefined
      if (completed?.userMessage.id === terminalStreamId) updateCompletedTurn(null)
    }

    void recoverPendingClientWorkflowTools(mappedMessages)

    const hasPersistedStreamingFile = chatHistory.resources.some((r) => r.id === 'streaming-file')
    if (hasPersistedStreamingFile) {
      requestJson(removeMothershipChatResourceContract, {
        body: {
          chatId: chatHistory.id,
          resourceType: 'file',
          resourceId: 'streaming-file',
        },
      }).catch(() => {})
    }

    flushPendingResources(chatHistory.id)

    // Browser and terminal rows stored by older clients are dropped: the
    // desktop app's live tab lists are what put those tabs in the strip now.
    const persistedResources = sanitizeChatResources(
      chatHistory.resources.filter((r) => r.id !== 'streaming-file')
    )
    const keyOf = chatResourceKeyFor(workspaceId)
    let updatedResources = resourcePersistenceQueue.applyPendingUpdates(
      chatHistory.id,
      persistedResources
    )
    /** Recovery discards interim search tabs without taking an already visible panel away. */
    if (
      requestModeRef.current === 'assistant' &&
      !sendingRef.current &&
      (!activeStreamId || isTerminalStreamStatus(chatHistory.streamSnapshot?.status))
    ) {
      for (const resource of updatedResources) {
        if (
          resource.type === 'search' &&
          getChatResourceSelectionId(resource) !== selectedResourceIdRef.current &&
          !resourcesRef.current.some((visible) => keyOf(visible) === keyOf(resource))
        ) {
          removeResource(resource)
        }
      }
      updatedResources = resourcePersistenceQueue.applyPendingUpdates(
        chatHistory.id,
        persistedResources
      )
    }
    // A stored panel this client cannot open is kept out of the tab strip
    // rather than restored onto an error, but stays in the stored set so the
    // desktop app still gets it back.
    const pendingOrder = pendingResourceReorders.get(chatHistory.id)
    const projectedResources = pendingOrder
      ? (reorderStoredChatResources(updatedResources, pendingOrder, workspaceId) ??
        updatedResources)
      : updatedResources
    const keepSearchPanelStable =
      requestModeRef.current === 'assistant' &&
      (sendingRef.current ||
        (activeStreamId && !isTerminalStreamStatus(chatHistory.streamSnapshot?.status)))
    const restorableResources = projectedResources
      .filter(canDisplayResource)
      .flatMap((resource) => {
        if (!keepSearchPanelStable || resource.type !== 'search') return [resource]
        const visible = resourcesRef.current.find((item) => keyOf(item) === keyOf(resource))
        if (visible) return [visible]
        return getChatResourceSelectionId(resource) === selectedResourceIdRef.current
          ? [resource]
          : []
      })
    undisplayableResourcesRef.current = persistedResources.filter((r) => !canDisplayResource(r))
    // Keyed on everything the server holds, not just what is restorable, so a
    // resource being hidden cannot make it look local-only and get re-added.
    const serverKeys = new Set(persistedResources.map((r) => keyOf(r)))
    const localOnly = resourcesRef.current.filter(
      (r) =>
        r.id !== 'streaming-file' &&
        !serverKeys.has(keyOf(r)) &&
        (isEphemeralResource(r) || resourcePersistenceQueue.hasPendingUpsert(chatHistory.id, r))
    )
    // Server order is authoritative for persisted resources, but local-only
    // items (pending-persist adds and synthetic ephemeral panels)
    // keep their current on-screen position — hydration reruns on every send
    // and stream completion, and appending them at the end made those tabs
    // visibly jump/flash each time.
    const localOnlyKeys = new Set(localOnly.map((r) => keyOf(r)))
    const mergedResources = restorableResources.filter((r) => !localOnlyKeys.has(keyOf(r)))
    for (const resource of localOnly) {
      const currentIndex = resourcesRef.current.findIndex((r) => keyOf(r) === keyOf(resource))
      const insertAt =
        currentIndex < 0 ? mergedResources.length : Math.min(currentIndex, mergedResources.length)
      mergedResources.splice(insertAt, 0, resource)
    }
    const resourcesUnchanged =
      JSON.stringify(mergedResources) === JSON.stringify(resourcesRef.current)

    if (mergedResources.length > 0) {
      // An explicit selection wins. Otherwise pin the last resource the server
      // holds, not the last on screen: local-only browser tabs can land before
      // the history does, and which side arrives first must not decide which
      // tab the chat opens on. When the server holds nothing it writes no
      // fallback at all: the selection stays empty so the shown resource can be
      // resolved against the tab the desktop app remembers.
      const selectedResourceId = selectedResourceIdRef.current
      const hydratedActiveResourceId =
        selectedResourceId &&
        mergedResources.some(
          (resource) => getChatResourceSelectionId(resource) === selectedResourceId
        )
          ? selectedResourceId
          : restorableResources.length
            ? getChatResourceSelectionId(restorableResources[restorableResources.length - 1])
            : null
      // Replacing the array with an identical one still re-renders the tab
      // strip and panel — skip the no-op so open panels don't flash.
      if (!resourcesUnchanged) {
        // The ref is set eagerly so a request sent in this commit still
        // attaches a resource, through the same rule the render path uses.
        activeResourceIdRef.current = resolveEffectiveResourceId(
          mergedResources,
          hydratedActiveResourceId,
          nativeActiveTabIdsRef.current
        )
        setResources(mergedResources)
        setActiveResourceId(hydratedActiveResourceId)
      }

      // Restored workflow tabs are verified against the server instead of
      // seeded into the registry: a chat can outlive its workflows, and
      // fabricating entries for deleted ones polluted the sidebar.
      const workflowResources = persistedResources.filter((r) => r.type === 'workflow')
      if (workflowResources.length > 0) {
        void reconcileHydratedWorkflowResources(chatHistory.id, workflowResources)
      }
    } else if (resourcesRef.current.length > 0 || hasPersistedStreamingFile) {
      activeResourceIdRef.current = null
      setResources([])
      setActiveResourceId(null)
    }

    const snapshotPreviewSessions = Array.isArray(chatHistory.streamSnapshot?.previewSessions)
      ? (chatHistory.streamSnapshot.previewSessions as FilePreviewSession[])
      : []
    if (snapshotPreviewSessions.length > 0) {
      seedPreviewSessions(snapshotPreviewSessions)
    }

    if (shouldReconnectActiveStream && activeStreamId) {
      const gen = ++streamGenRef.current
      const abortController = new AbortController()
      cancelActiveStreamRecovery()
      const replacedController = abortControllerRef.current
      if (replacedController && !replacedController.signal.aborted) {
        replacedController.abort('superseded_chat_history_reconnect')
      }
      cancelActiveStreamReader()
      abortControllerRef.current = abortController
      streamIdRef.current = activeStreamId
      attachActiveTurn(chatHistory, activeStreamId)
      setTransportStreaming()

      // Load-time reconnects always rebuild the live turn from the Redis
      // replay buffer (seq 0): the buffer is the source of truth for an
      // in-flight turn, and any local state here is detached from the stream
      // loop that produced it. The DB transcript only supplies prior turns.
      // If the buffer is empty on a terminal run, the resume flow finalizes
      // and refetches the persisted transcript from the DB instead.
      const assistantId = getLiveAssistantMessageId(activeStreamId)
      streamingContentRef.current = ''
      streamingBlocksRef.current = []
      lastCursorRef.current = '0'

      const reconnect = async () => {
        const succeeded = await retryReconnectRef.current({
          streamId: activeStreamId,
          assistantId,
          gen,
          targetChatId: chatHistory.id,
        })
        if (succeeded && streamGenRef.current === gen && sendingRef.current) {
          finalizeRef.current({ targetChatId: chatHistory.id })
          return
        }
        if (succeeded && streamGenRef.current === gen) {
          setTransportIdle()
          abortControllerRef.current = null
          return
        }
        if (!succeeded && streamGenRef.current === gen) {
          try {
            finalizeRef.current({
              error: true,
              targetChatId: chatHistory.id,
              streamTerminal: false,
            })
          } catch {
            setTransportIdle()
            abortControllerRef.current = null
            setError({ title: "Couldn't resume response" })
          }
        }
      }
      reconnect()
    }
  }, [
    chatHistory,
    workspaceId,
    cancelActiveStreamReader,
    cancelActiveStreamRecovery,
    flushPendingResources,
    reconcileHydratedWorkflowResources,
    removeResource,
    recoverPendingClientWorkflowTools,
    seedPreviewSessions,
    setTransportIdle,
    setTransportStreaming,
    updateCompletedTurn,
  ])

  const processSSEStream = useCallback(
    async (
      reader: ReadableStreamDefaultReader<Uint8Array>,
      assistantId: string,
      expectedGen?: number,
      options?: {
        preserveExistingState?: boolean
        resumeCursor?: string
        deferFlushes?: boolean
        suppressedWorkflowToolStartIds?: ReadonlySet<string>
        targetChatId?: string
        shouldContinue?: () => boolean
      }
    ) => {
      const desktopTurn = streamIdRef.current ? desktopTools.turn(streamIdRef.current) : undefined
      const activityTracker = getResourceActivityTracker(
        expectedGen ?? streamGenRef.current,
        options?.targetChatId
      )
      const activityScopeId = () => activityTracker.currentScopeId
      const startBrowserAgentRunForStream = (runId: string) => {
        const scopeId = activityScopeId()
        setTrackedBrowserRun(activityTracker, scopeId, runId, true)
      }
      const endBrowserAgentRunForStream = (runId: string) => {
        const scopeId = activityScopeId()
        setTrackedBrowserRun(activityTracker, scopeId, runId, false)
      }
      const startClientBrowserToolForStream = (
        toolCallId: string,
        toolName: string,
        toolArgs: Record<string, unknown>,
        eventTs?: string
      ) => {
        const scopeId = activityScopeId()
        startClientBrowserTool(toolCallId, toolName, toolArgs, scopeId, eventTs, desktopTurn)
      }
      const startClientTerminalToolForStream = (
        toolCallId: string,
        toolName: string,
        toolArgs: Record<string, unknown>,
        eventTs?: string
      ) => {
        const scopeId = activityScopeId()
        trackTerminalToolCall(activityTracker, scopeId, toolCallId)
        startClientTerminalTool(toolCallId, toolName, toolArgs, scopeId, eventTs)
      }
      const clearStreamResourceActivity = () => clearResourceActivity(activityTracker, true)
      const ctx = createStreamLoopContext({
        onSteeringApplied: (steeringId) => confirmSteerRef.current(steeringId),
        requestMode: requestModeRef.current,
        citedSourcesEnabled: requestModeRef.current === 'assistant',
        refreshRoute: () => router.refresh(),
        viewerId,
        workspaceId,
        organizationId,
        queryClient,
        assistantId,
        expectedGen,
        options: options ?? {},
        setPendingMessages,
        setResolvedChatId,
        adoptResolvedChatId,
        setResources,
        setActiveResourceId,
        addResource,
        removeResource,
        discardPendingResourceUpsert,
        startClientWorkflowTool,
        startClientLocalFilesystemTool: (toolCallId, toolName, toolArgs) =>
          startClientLocalFilesystemTool(toolCallId, toolName, toolArgs, desktopTurn),
        startClientComputerTool: (toolCallId, args, eventTs) => {
          const lease = desktopTurn?.lease()
          void executeComputerToolOnClient(toolCallId, args, eventTs, lease?.signal).finally(() =>
            lease?.release()
          )
        },
        startClientBrowserTool: startClientBrowserToolForStream,
        startClientTerminalTool: startClientTerminalToolForStream,
        startBrowserAgentRun: startBrowserAgentRunForStream,
        endBrowserAgentRun: endBrowserAgentRunForStream,
        clearBrowserAgentRuns: clearStreamResourceActivity,
        upsertMothershipChatHistory: upsertChatHistory,
        ensureWorkflowInRegistry,
        onPreviewPhase,
        applyPreviewSessionUpdate,
        removePreviewSessionImmediate,
        promoteFileResource,
        shouldAutoActivatePreviewSession,
        buildAssistantSnapshotMessage,
        hasTerminalPersistedAssistantForStream,
        reconcileLiveAssistantTurn,
        streamGenRef,
        streamingBlocksRef,
        streamingContentRef,
        chatIdRef,
        selectedChatIdRef,
        streamIdRef,
        revealedSimKeys,
        pendingUserMsgRef,
        activeTurnRef,
        resourcesRef,
        activeResourceIdRef,
        onTitleUpdateRef,
        onResourceEventRef,
        previewSessionRef,
        previewSessionsRef,
        latestPreviewTargetToolCallIdRef,
        activePreviewSessionIdRef,
        completedPreviewResourceHandoffRef,
        previewActivationOwnerRef,
      })
      const { state, ops } = ctx
      if (ops.isStale()) {
        void reader.cancel().catch(() => {})
        return { sawStreamError: false, sawComplete: false }
      }
      streamReaderRef.current = reader

      try {
        await readSSELines(reader, {
          idleTimeoutMs: STREAM_IDLE_TIMEOUT_MS,
          onData: (raw) => {
            if (state.sawCompleteEvent) return true
            if (ops.isStale()) return

            const parsedResult = parsePersistedStreamEventEnvelopeJson(raw)
            if (!parsedResult.ok) {
              const error = createStreamSchemaValidationError(parsedResult, 'Live SSE event.')
              logger.error('Rejected chat SSE event due to client-side schema enforcement', {
                reason: parsedResult.reason,
                message: parsedResult.message,
                errors: parsedResult.errors,
                error: error.message,
              })
              throw error
            }
            const parsed = parsedResult.event

            if (parsed.trace?.requestId && parsed.trace.requestId !== state.streamRequestId) {
              state.streamRequestId = parsed.trace.requestId
              streamRequestIdRef.current = state.streamRequestId
              ops.flush()
            }
            if (parsed.stream?.streamId) {
              streamIdRef.current = parsed.stream.streamId
            }
            const eventCursor = parsed.stream?.cursor ?? String(parsed.seq)
            if (isAlreadyProcessedStreamCursor(eventCursor, lastCursorRef.current)) {
              return
            }
            if (eventCursor) {
              lastCursorRef.current = eventCursor
            }

            logger.debug('SSE event received', parsed)
            dispatchStreamEvent(ctx, parsed)
            if (state.sawCompleteEvent) return true
          },
        })
      } finally {
        // A transport read failure may reconnect this same generation. Keep
        // its exact resource activity alive until a terminal stream event or
        // finalize/Stop establishes the real boundary.
        if (state.sawStreamError) {
          clearStreamResourceActivity()
          state.browserAgentRunIds.clear()
        }
        if (state.sawStreamError && !state.sawCompleteEvent) {
          applyTurnTerminal(state.model, 'error')
          ops.flush()
        }
        if (state.scheduledTextFlushFrame !== null) {
          cancelAnimationFrame(state.scheduledTextFlushFrame)
          state.scheduledTextFlushFrame = null
          ops.flush()
        }
        if (state.scheduledTextFlushTimer !== null) {
          clearTimeout(state.scheduledTextFlushTimer)
          state.scheduledTextFlushTimer = null
          ops.flush()
        }
        // Batch-replay mode publishes exactly one snapshot, here at the end,
        // so the rendered message goes stale-prefix -> full in a single step
        // instead of collapsing and re-revealing through partial flushes.
        if (options?.deferFlushes) {
          ops.forceFlush()
        }
        if (streamReaderRef.current === reader) {
          streamReaderRef.current = null
        }
      }
      // The server's verdict priority (its backendFinishedTurn rule): a terminal
      // complete{status:complete} outranks any non-fatal mid-stream error frame —
      // subagent hiccups the orchestrator recovered from are inline content, not the
      // turn's outcome. Conversely complete{status:error} is an error even when no
      // error frame preceded it. Deciding here means every consumer (send path,
      // reconnect replay, live tail) inherits the same rule.
      const terminalStatus = state.completionStatus
      const settledError =
        terminalStatus === 'complete' || state.inputApplied
          ? false
          : state.sawStreamError || terminalStatus === 'error'
      return { sawStreamError: settledError, sawComplete: state.sawCompleteEvent }
    },
    [
      router,
      viewerId,
      workspaceId,
      queryClient,
      addResource,
      removeResource,
      discardPendingResourceUpsert,
      startClientWorkflowTool,
      startClientLocalFilesystemTool,
      startClientTerminalTool,
      getResourceActivityTracker,
      clearResourceActivity,
      adoptResolvedChatId,
      upsertChatHistory,
      onPreviewPhase,
      applyPreviewSessionUpdate,
      removePreviewSessionImmediate,
      promoteFileResource,
      shouldAutoActivatePreviewSession,
    ]
  )
  processSSEStreamRef.current = processSSEStream

  const getActiveStreamIdForChat = useCallback(
    async (
      chatId: string,
      signal?: AbortSignal
    ): Promise<{ loaded: boolean; refused?: boolean; streamId: string | null }> => {
      const cached = queryClient.getQueryData<MothershipChatHistory>(
        mothershipChatKeys.detail(chatId)
      )

      try {
        const fetchSignal = combineAbortSignals(
          signal,
          createTimeoutSignal(CHAT_HISTORY_RECOVERY_TIMEOUT_MS)
        )
        const history = await fetchMothershipChatHistory(chatId, fetchSignal, () =>
          queryClient.getQueryData<MothershipChatHistory>(mothershipChatKeys.detail(chatId))
        )
        if (signal?.aborted || fetchSignal?.aborted) return { loaded: false, streamId: null }
        queryClient.setQueryData(mothershipChatKeys.detail(chatId), history)
        return { loaded: true, streamId: history.activeStreamId ?? null }
      } catch (error) {
        logger.warn('Failed to load chat history while recovering stream', {
          chatId,
          error: toError(error).message,
        })
        /** A refused read means the chat is gone or no longer the viewer's; its cached turn is stale. */
        if (isRefusedReadError(error)) return { loaded: false, refused: true, streamId: null }
        return { loaded: false, streamId: cached?.activeStreamId ?? null }
      }
    },
    [queryClient]
  )

  const fetchStreamBatch = useCallback(
    async (
      streamId: string,
      afterCursor: string,
      signal?: AbortSignal
    ): Promise<StreamBatchResponse> => {
      const fetchSignal = combineAbortSignals(
        signal,
        createTimeoutSignal(STREAM_BATCH_FETCH_TIMEOUT_MS)
      )
      // boundary-raw-fetch: stream-resume batch endpoint requires dynamic per-request traceparent header propagation that the contract layer does not model, and the response is consumed alongside live SSE tail fetches
      const response = await fetch(
        `/api/mothership/chat/stream?${streamReconnectQuery(streamId, afterCursor, logResyncedStreamIdRef.current === streamId)}&batch=true`,
        {
          signal: fetchSignal,
          ...(streamTraceparentRef.current
            ? { headers: { traceparent: streamTraceparentRef.current } }
            : {}),
        }
      )
      if (response.status === 404) {
        throw new StreamGoneError(streamId)
      }
      if (!response.ok) {
        throw streamRequestError(response.status, 'Stream resume batch failed')
      }
      return parseStreamBatchResponse(await response.json())
    },
    []
  )

  const resolveChatIdForStream = useCallback(
    async (
      streamId: string,
      options?: { preferExistingChatId?: boolean; signal?: AbortSignal }
    ): Promise<string | undefined> => {
      if (options?.preferExistingChatId !== false) {
        const existingChatId = chatIdRef.current ?? selectedChatIdRef.current
        if (existingChatId) return existingChatId
      }

      const deadline = Date.now() + STREAM_CHAT_ID_RESOLVE_TIMEOUT_MS
      let retryDelayMs = 250
      let lastError: unknown

      while (Date.now() < deadline) {
        if (options?.signal?.aborted) throw createAbortError(options.signal)
        const remainingMs = Math.max(1, deadline - Date.now())
        try {
          const batch = await fetchStreamBatch(
            streamId,
            '0',
            combineAbortSignals(
              options?.signal,
              createTimeoutSignal(Math.min(remainingMs, STREAM_BATCH_FETCH_TIMEOUT_MS))
            )
          )
          const chatId = resolveChatIdFromStreamBatch(batch)
          if (chatId) return chatId
        } catch (error) {
          lastError = error
          if (error instanceof Error && error.name === 'AbortError' && Date.now() >= deadline) {
            break
          }
        }

        await sleepWithAbort(
          Math.min(retryDelayMs, Math.max(1, deadline - Date.now())),
          options?.signal
        )
        retryDelayMs = Math.min(retryDelayMs * 2, 2000)
      }

      if (lastError) {
        logger.warn('Failed to resolve chat id for stream before timeout', {
          streamId,
          error: toError(lastError).message,
        })
      }
      return undefined
    },
    [fetchStreamBatch]
  )
  const resolveDetachedChatForStream = useCallback(
    async (streamId: string, signal?: AbortSignal): Promise<DetachedChatResolution> => {
      try {
        const batch = await fetchStreamBatch(streamId, '0', signal)
        const chatId = resolveChatIdFromStreamBatch(batch)
        return {
          ...(chatId ? { chatId } : {}),
          terminal: !chatId && isTerminalStreamStatus(batch.status),
        }
      } catch (error) {
        // A gone stream cannot yield a durable owner later. Network and
        // timeout failures remain retryable, so detached native resources
        // survive long offline windows instead of being orphaned after a
        // fixed number of attempts.
        return { terminal: isStreamGoneError(error) }
      }
    },
    [fetchStreamBatch]
  )
  resolveDetachedChatForStreamRef.current = resolveDetachedChatForStream

  const seedStreamBatchPreviewSessions = useCallback(
    (batch: StreamBatchResponse) => {
      if (Array.isArray(batch.previewSessions) && batch.previewSessions.length > 0) {
        seedPreviewSessions(batch.previewSessions)
      }
    },
    [seedPreviewSessions]
  )

  const attachToExistingStream = useCallback(
    async (opts: {
      streamId: string
      assistantId: string
      expectedGen: number
      initialBatch?: StreamBatchResponse | null
      afterCursor?: string
      targetChatId?: string
      shouldContinue?: () => boolean
    }): Promise<{ error: boolean; aborted: boolean }> => {
      const {
        streamId,
        assistantId,
        expectedGen,
        afterCursor = '0',
        targetChatId,
        shouldContinue,
      } = opts

      const isStaleReconnect = () =>
        streamGenRef.current !== expectedGen ||
        abortControllerRef.current?.signal.aborted === true ||
        shouldContinue?.() === false

      if (isStaleReconnect()) {
        return { error: false, aborted: true }
      }

      // `afterCursor` must be the cursor the current streaming refs correspond
      // to (or '0' with a fresh rebuild) — the seed replay re-baselines the
      // rebuilt model's seq high-water mark to it, so a cursor ahead of the
      // refs silently drops the seed events as replays.
      const initialReplaySelection: Pick<
        ReconnectReplaySelection,
        'afterCursor' | 'preserveExistingState'
      > = applyReconnectReplaySelection(streamId, afterCursor)
      let latestCursor = initialReplaySelection.afterCursor
      let preserveNextReplayState = initialReplaySelection.preserveExistingState
      let seedEvents = opts.initialBatch?.events ?? []
      let streamStatus = opts.initialBatch?.status ?? 'unknown'
      let suppressedSeedWorkflowToolStartIds = getReplayCompletedWorkflowToolCallIds(seedEvents)

      setTransportStreaming()
      setError(null)

      try {
        while (streamGenRef.current === expectedGen) {
          if (seedEvents.length > 0) {
            const replayResult = await processSSEStreamRef.current(
              buildReplayStream(seedEvents).getReader(),
              assistantId,
              expectedGen,
              {
                preserveExistingState: preserveNextReplayState,
                resumeCursor: latestCursor,
                deferFlushes: true,
                suppressedWorkflowToolStartIds: suppressedSeedWorkflowToolStartIds,
                ...(opts.initialBatch?.desktopToolsOnDevice ? { desktopToolsOnDevice: true } : {}),
                ...(targetChatId ? { targetChatId } : {}),
                ...(shouldContinue ? { shouldContinue } : {}),
              }
            )
            if (isStaleReconnect()) {
              return { error: false, aborted: true }
            }
            latestCursor = String(seedEvents[seedEvents.length - 1]?.eventId ?? latestCursor)
            lastCursorRef.current = latestCursor
            seedEvents = []
            preserveNextReplayState = true
            suppressedSeedWorkflowToolStartIds = new Set()

            if (replayResult.sawStreamError) {
              return { error: true, aborted: false }
            }
            /** The batch already holds the turn's end, though its status was read before it. */
            if (replayResult.sawComplete) {
              return { error: false, aborted: false }
            }
          }

          if (isTerminalStreamStatus(streamStatus)) {
            if (streamStatus === 'error') {
              setError(RECONNECT_TAIL_ERROR)
            }
            return { error: streamStatus === 'error', aborted: false }
          }

          const activeAbort = abortControllerRef.current
          if (!activeAbort || activeAbort.signal.aborted) {
            return { error: false, aborted: true }
          }

          logger.info('Opening live stream tail', { streamId, afterCursor: latestCursor })

          // boundary-raw-fetch: live SSE tail endpoint streams events consumed via response.body.getReader() and processSSEStream
          const sseRes = await fetch(
            `/api/mothership/chat/stream?${streamReconnectQuery(streamId, latestCursor, logResyncedStreamIdRef.current === streamId)}`,
            {
              signal: activeAbort.signal,
              ...(streamTraceparentRef.current
                ? { headers: { traceparent: streamTraceparentRef.current } }
                : {}),
            }
          )
          if (sseRes.status === 404) {
            throw new StreamGoneError(streamId)
          }
          if (!sseRes.ok || !sseRes.body) {
            throw streamRequestError(sseRes.status, 'Reconnect stream request failed')
          }

          if (isStaleReconnect()) {
            void sseRes.body.cancel().catch(() => {})
            return { error: false, aborted: true }
          }

          // Re-sent from the worker's log with cursors restarting at 1: rebuild from empty.
          if (sseRes.headers.get(MOTHERSHIP_STREAM_REPLAY_HEADER) === 'log') {
            logResyncedStreamIdRef.current = streamId
            const reset = applyReconnectReplaySelection(streamId, '0')
            latestCursor = reset.afterCursor
            preserveNextReplayState = reset.preserveExistingState
          }

          setTransportStreaming()

          const liveResult = await processSSEStreamRef.current(
            sseRes.body.getReader(),
            assistantId,
            expectedGen,
            {
              preserveExistingState: preserveNextReplayState,
              resumeCursor: latestCursor,
              ...(sseRes.headers.get(MOTHERSHIP_DESKTOP_EXECUTOR_HEADER) === 'device'
                ? { desktopToolsOnDevice: true }
                : {}),
              ...(targetChatId ? { targetChatId } : {}),
              ...(shouldContinue ? { shouldContinue } : {}),
            }
          )
          preserveNextReplayState = true

          if (liveResult.sawStreamError) {
            return { error: true, aborted: false }
          }

          if (liveResult.sawComplete) {
            return { error: false, aborted: false }
          }

          if (isStaleReconnect()) {
            return { error: false, aborted: true }
          }

          setTransportStreaming()

          latestCursor = lastCursorRef.current || latestCursor

          logger.warn('Live stream ended without terminal event, fetching batch', {
            streamId,
            latestCursor,
          })

          const batch = await fetchStreamBatch(streamId, latestCursor, activeAbort.signal)
          if (isStaleReconnect()) {
            return { error: false, aborted: true }
          }
          seedStreamBatchPreviewSessions(batch)
          seedEvents = batch.events
          streamStatus = batch.status
          suppressedSeedWorkflowToolStartIds = getReplayCompletedWorkflowToolCallIds(seedEvents)

          // `latestCursor` stays at the pre-batch position so the seed replay
          // at the top of the loop folds the batch events into the model; the
          // replay advances the cursor after applying them.

          if (batch.events.length === 0 && !isTerminalStreamStatus(batch.status)) {
            if (activeAbort.signal.aborted || streamGenRef.current !== expectedGen) {
              return { error: false, aborted: true }
            }
            /* A middlebox that closes the SSE tail promptly makes this loop spin
               tail->batch->tail with zero delay. An empty non-terminal batch means
               nothing new arrived — pace the next cycle instead of hammering. */
            await sleep(1_000)
          }
        }

        return { error: false, aborted: true }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return { error: false, aborted: true }
        }
        throw err
      }
    },
    [
      applyReconnectReplaySelection,
      fetchStreamBatch,
      seedStreamBatchPreviewSessions,
      setTransportStreaming,
    ]
  )

  const resumeOrFinalize = useCallback(
    async (opts: {
      streamId: string
      assistantId: string
      gen: number
      afterCursor: string
      signal?: AbortSignal
      targetChatId?: string
      shouldContinue?: () => boolean
    }): Promise<void> => {
      const { streamId, assistantId, gen, afterCursor, signal, targetChatId, shouldContinue } = opts

      if (streamGenRef.current !== gen || signal?.aborted || shouldContinue?.() === false) return

      const replaySelection = applyReconnectReplaySelection(streamId, afterCursor)
      const batch = await fetchStreamBatch(streamId, replaySelection.afterCursor, signal)
      if (streamGenRef.current !== gen || shouldContinue?.() === false) return
      seedStreamBatchPreviewSessions(batch)

      if (isTerminalStreamStatus(batch.status)) {
        if (batch.events.length > 0) {
          await processSSEStreamRef.current(
            buildReplayStream(batch.events).getReader(),
            assistantId,
            gen,
            {
              preserveExistingState: replaySelection.preserveExistingState,
              resumeCursor: replaySelection.afterCursor,
              deferFlushes: true,
              suppressedWorkflowToolStartIds: getReplayCompletedWorkflowToolCallIds(batch.events),
              ...(batch.desktopToolsOnDevice ? { desktopToolsOnDevice: true } : {}),
              ...(targetChatId ? { targetChatId } : {}),
              ...(shouldContinue ? { shouldContinue } : {}),
            }
          )
        }
        if (streamGenRef.current !== gen || shouldContinue?.() === false) return
        finalizeRef.current({
          ...(batch.status === 'error' ? { error: true } : {}),
          ...(targetChatId ? { targetChatId } : {}),
        })
        return
      }

      // Pass the cursor the streaming refs correspond to — NOT the batch's
      // last event id. The seed replay re-baselines the rebuilt model to this
      // cursor before folding the batch in; a cursor already advanced past
      // the batch made the replay drop every event as a duplicate, which
      // rendered an empty message (and suffix-only text once the tail
      // appended to it).
      const reconnectResult = await attachToExistingStream({
        streamId,
        assistantId,
        expectedGen: gen,
        initialBatch: batch,
        ...(targetChatId ? { targetChatId } : {}),
        ...(shouldContinue ? { shouldContinue } : {}),
        afterCursor: replaySelection.afterCursor,
      })

      if (
        streamGenRef.current === gen &&
        !reconnectResult.aborted &&
        shouldContinue?.() !== false
      ) {
        finalizeRef.current({
          ...(reconnectResult.error ? { error: true } : {}),
          ...(targetChatId ? { targetChatId } : {}),
        })
      } else if (
        streamGenRef.current === gen &&
        reconnectResult.aborted &&
        !sendingRef.current &&
        shouldContinue?.() !== false
      ) {
        setTransportIdle()
      }
    },
    [
      applyReconnectReplaySelection,
      fetchStreamBatch,
      seedStreamBatchPreviewSessions,
      attachToExistingStream,
      setTransportIdle,
    ]
  )

  const retryReconnect = useCallback(
    async (opts: RetryReconnectOptions): Promise<boolean> => {
      const { streamId, assistantId, gen, targetChatId, shouldContinue, recheckWhenExhausted = true } =
        opts

      const isStaleReconnect = () =>
        streamGenRef.current !== gen ||
        abortControllerRef.current?.signal.aborted === true ||
        shouldContinue?.() === false

      /**
       * An attempt whose tail delivered new events re-attached successfully, so
       * the failure after it starts a fresh budget at the base delay. Only
       * failures without progress count toward exhaustion, which keeps separate
       * network drops hours apart in a long turn from adding up.
       */
      let attempt = 0
      while (attempt <= MAX_RECONNECT_ATTEMPTS) {
        if (isStaleReconnect()) return true
        const cursorBeforeAttempt = lastCursorRef.current

        if (attempt > 0) {
          const delayMs = Math.min(
            RECONNECT_BASE_DELAY_MS * 2 ** (attempt - 1),
            RECONNECT_MAX_DELAY_MS
          )
          logger.warn('Reconnect attempt', {
            streamId,
            attempt,
            maxAttempts: MAX_RECONNECT_ATTEMPTS,
            delayMs,
          })

          if (isStaleReconnect()) return true

          setTransportStreaming()
          try {
            await sleepWithAbort(delayMs, abortControllerRef.current?.signal)
          } catch (err) {
            if (!(err instanceof Error) || err.name !== 'AbortError') {
              throw err
            }
          }
          if (isStaleReconnect()) {
            return true
          }
        }

        try {
          await resumeOrFinalize({
            streamId,
            assistantId,
            gen,
            afterCursor: lastCursorRef.current || '0',
            signal: abortControllerRef.current?.signal,
            ...(targetChatId ? { targetChatId } : {}),
            ...(shouldContinue ? { shouldContinue } : {}),
          })
          if (streamGenRef.current !== gen) {
            return true
          }
          if (abortControllerRef.current?.signal.aborted) {
            return true
          }
          if (!sendingRef.current) {
            setTransportIdle()
            return true
          }
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') {
            return true
          }
          if (isStreamGoneError(err)) {
            // Nothing left to resume (no run for the stream) — the persisted
            // DB transcript is authoritative now. Finalize so the detail
            // query refetches it instead of surfacing a reconnect error.
            logger.warn('Stream no longer exists; falling back to persisted transcript', {
              streamId,
            })
            if (streamGenRef.current === gen) {
              finalizeRef.current({ ...(targetChatId ? { targetChatId } : {}) })
            }
            return true
          }
          if (isStreamSchemaValidationError(err)) {
            logger.error('Reconnect halted by client-side stream schema enforcement', {
              streamId,
              attempt: attempt + 1,
              error: err.message,
            })
            if (streamGenRef.current === gen) {
              setError(chatErrorFrom("Couldn't get response", err))
            }
            return false
          }
          if (isStreamAccessRefused(err)) {
            logger.warn('Reconnect halted: the stream refused this viewer', {
              streamId,
              status: err.status,
            })
            if (streamGenRef.current === gen) setError(RECONNECT_TAIL_ERROR)
            return false
          }
          logger.warn('Reconnect attempt failed', {
            streamId,
            attempt: attempt + 1,
            error: toError(err).message,
          })
        }
        attempt = lastCursorRef.current !== cursorBeforeAttempt ? 1 : attempt + 1
      }

      logger.error('All reconnect attempts exhausted', {
        streamId,
        maxAttempts: MAX_RECONNECT_ATTEMPTS,
      })
      if (streamGenRef.current === gen) {
        /**
         * Never give up silently: surface the failure so the pane shows why
         * the live stream stopped instead of a torn-down transcript. Callers
         * own the finalize on a false return (every call site finalizes with
         * error: true), which refetches the persisted transcript; if the
         * server turn is still running, the visibility/online recovery path
         * re-attaches on the next pageshow/visible/online event.
         */
        setError(RECONNECT_TAIL_ERROR)
        /**
         * The tab may stay visible (no pageshow/visible/online event will ever
         * fire) while the server turn keeps running detached. One bounded
         * recheck re-enters recovery once the transient network condition has
         * had time to clear; recovery itself no-ops when nothing is active. A
         * recheck that runs out in turn schedules no other.
         */
        cancelReconnectRecheck()
        if (recheckWhenExhausted) {
          reconnectExhaustedRecheckTimerRef.current = setTimeout(() => {
            reconnectExhaustedRecheckTimerRef.current = null
            void recoverActiveStreamRef.current('exhausted_recheck')
          }, RECONNECT_EXHAUSTED_RECHECK_MS)
        }
      }
      return false
    },
    [cancelReconnectRecheck, resumeOrFinalize, setTransportIdle, setTransportStreaming]
  )
  retryReconnectRef.current = retryReconnect

  const recoverActiveStreamFromRedis = useCallback(
    async (reason: ActiveStreamRecoveryReason): Promise<void> => {
      const startingChatId = chatIdRef.current
      const startingSelectedChatId = selectedChatIdRef.current
      const chatId = startingChatId ?? startingSelectedChatId
      if (!chatId) return

      const subjectKey = buildRecoverySubjectKey(startingChatId, startingSelectedChatId)
      /* A return signal supersedes a recovery already in flight, as it supersedes the
         send's own reader: that recovery's tail may have gone silent while the tab was
         away or offline, or it may be sleeping out a reconnect backoff, and either
         would hold the stream for up to the idle timeout or the backoff. */
      const existingRecovery = activeStreamReturnRecoveryRef.current
      if (existingRecovery) {
        existingRecovery.controller.abort(
          existingRecovery.subjectKey === subjectKey
            ? 'superseded_by_return'
            : 'replaced_by_new_recovery_subject'
        )
        activeStreamReturnRecoveryRef.current = null
      }

      const recoveryController = new AbortController()
      const recovery = (async () => {
        const observedGeneration = streamGenRef.current
        const isSameRecoverySubject = () =>
          chatIdRef.current === startingChatId &&
          selectedChatIdRef.current === startingSelectedChatId &&
          !recoveryController.signal.aborted

        const cached = queryClient.getQueryData<MothershipChatHistory>(
          mothershipChatKeys.detail(chatId)
        )
        const fallbackStreamId =
          streamIdRef.current ?? activeTurnRef.current?.userMessageId ?? cached?.activeStreamId
        const loadedStream = await getActiveStreamIdForChat(chatId, recoveryController.signal)
        if (loadedStream.refused) return
        /* The chat no longer lists a running turn, but this surface is still showing
           one: it ended while nothing here was listening (its reader went silent, or a
           recovery it superseded was attached). Resolve that stream instead of
           leaving it running: its terminal state replays the rest and finalizes. A
           send whose POST has not answered yet is such a stream only once the loaded
           chat holds its message (the server admitted it, and the answer is lost);
           until then it may still be on its way, and recovering it would abort it. */
        const pendingAdmission = pendingChatAdmissionRef.current
        const admitted =
          !pendingAdmission ||
          (loadedStream.loaded &&
            queryClient
              .getQueryData<MothershipChatHistory>(mothershipChatKeys.detail(chatId))
              ?.messages.some((message) => message.id === pendingAdmission.userMessageId) === true)
        /* A POST still on its way owns this surface whatever the chat lists (another
           tab's turn, or nothing yet): recovering would abort it before the server
           answers, and that answer (the stream, or a busy refusal that re-queues the
           message) is what must decide what comes next. */
        if (!admitted) return
        const locallyRunningStreamId = sendingRef.current
          ? (streamIdRef.current ?? activeTurnRef.current?.userMessageId)
          : undefined
        const streamId = loadedStream.loaded
          ? (loadedStream.streamId ?? locallyRunningStreamId)
          : fallbackStreamId
        if (
          !isSameRecoverySubject() ||
          streamGenRef.current !== observedGeneration ||
          pendingStopPromiseRef.current !== null ||
          !streamId ||
          locallyTerminalStreamIdRef.current === streamId
        ) {
          return
        }

        const recoveryGen = observedGeneration + 1
        const previousStreamId = streamIdRef.current ?? activeTurnRef.current?.userMessageId
        const afterCursor = previousStreamId === streamId ? lastCursorRef.current || '0' : '0'
        streamGenRef.current = recoveryGen
        setTransportStreaming()
        streamIdRef.current = streamId
        if (previousStreamId !== streamId) {
          resetStreamingBuffers()
          attachActiveTurn(
            queryClient.getQueryData<MothershipChatHistory>(mothershipChatKeys.detail(chatId)),
            streamId
          )
        }

        const replacedController = abortControllerRef.current
        if (replacedController && !replacedController.signal.aborted) {
          replacedController.abort('superseded_recovery')
        }

        const replacedReader = streamReaderRef.current
        streamReaderRef.current = null
        void replacedReader?.cancel().catch((error) => {
          logger.warn('Failed to cancel superseded stream reader during recovery', {
            chatId,
            streamId,
            error: toError(error).message,
          })
        })

        abortControllerRef.current = recoveryController

        logger.info('Recovering active stream after browser return', {
          reason,
          chatId,
          streamId,
          fromGeneration: observedGeneration,
          toGeneration: recoveryGen,
        })

        if (
          streamGenRef.current !== recoveryGen ||
          pendingStopPromiseRef.current !== null ||
          !isSameRecoverySubject()
        ) {
          return
        }
        if (locallyTerminalStreamIdRef.current === streamId) return

        const assistantId = getLiveAssistantMessageId(streamId)

        try {
          await resumeOrFinalize({
            streamId,
            assistantId,
            gen: recoveryGen,
            afterCursor,
            signal: recoveryController.signal,
            targetChatId: chatId,
            shouldContinue: isSameRecoverySubject,
          })
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') {
            return
          }
          logger.warn('Active stream recovery failed', {
            reason,
            chatId,
            streamId,
            error: toError(error).message,
          })

          const succeeded = await retryReconnectRef.current({
            streamId,
            assistantId,
            gen: recoveryGen,
            targetChatId: chatId,
            shouldContinue: isSameRecoverySubject,
            recheckWhenExhausted: reason !== 'exhausted_recheck',
          })
          if (!succeeded && streamGenRef.current === recoveryGen && isSameRecoverySubject()) {
            finalizeRef.current({ error: true, targetChatId: chatId, streamTerminal: false })
          }
        }
      })()

      activeStreamReturnRecoveryRef.current = {
        subjectKey,
        controller: recoveryController,
        promise: recovery,
      }
      try {
        await recovery
      } finally {
        if (activeStreamReturnRecoveryRef.current?.promise === recovery) {
          activeStreamReturnRecoveryRef.current = null
        }
      }
    },
    [getActiveStreamIdForChat, queryClient, resumeOrFinalize, setTransportStreaming]
  )
  recoverActiveStreamRef.current = recoverActiveStreamFromRedis

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return

    const recoverIfChatSelected = (reason: 'pageshow' | 'visible' | 'online') => {
      if (!chatIdRef.current && !selectedChatIdRef.current) return
      void recoverActiveStreamFromRedis(reason)
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        recoverIfChatSelected('visible')
      }
    }

    const handlePageShow = () => {
      recoverIfChatSelected('pageshow')
    }

    const handleOnline = () => {
      recoverIfChatSelected('online')
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('pageshow', handlePageShow)
    window.addEventListener('online', handleOnline)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('pageshow', handlePageShow)
      window.removeEventListener('online', handleOnline)
    }
  }, [recoverActiveStreamFromRedis])

  const persistStoppedResponse = useCallback(
    async (overrides?: {
      chatId?: string
      streamId?: string
      // `stopGeneration` must snapshot these BEFORE clearActiveTurn()
      // nulls the refs, or the fetch sees undefined.
      requestId?: string
      traceparent?: string
    }) => {
      const chatId = overrides?.chatId ?? chatIdRef.current
      const streamId = overrides?.streamId ?? streamIdRef.current
      if (!chatId || !streamId) return

      const requestId = overrides?.requestId ?? streamRequestIdRef.current
      const traceparent = overrides?.traceparent ?? streamTraceparentRef.current

      try {
        const res = await fetch(stopPathRef.current, {
          method: 'POST',
          signal: createTimeoutSignal(STOP_REQUEST_TIMEOUT_MS),
          headers: {
            'Content-Type': 'application/json',
            ...(traceparent ? { traceparent } : {}),
          },
          body: JSON.stringify({
            chatId,
            streamId,
            ...(requestId ? { requestId } : {}),
          }),
        })
        if (!res.ok) {
          const payload = await res.json().catch(() => null)
          throw new Error(
            typeof payload?.error === 'string' ? payload.error : "Couldn't save partial response"
          )
        }
        if (!overrides || streamIdRef.current === streamId) {
          streamingContentRef.current = ''
          streamingBlocksRef.current = []
        }
      } catch (err) {
        logger.warn('Failed to persist partial response', err)
        throw err instanceof Error ? err : new Error("Couldn't save partial response")
      }
    },
    []
  )

  const invalidateChatQueries = useCallback(
    (options?: { includeDetail?: boolean; targetChatId?: string }) => {
      const activeChatId = options?.targetChatId ?? chatIdRef.current
      if (options?.includeDetail !== false && activeChatId) {
        queryClient.invalidateQueries({
          queryKey: mothershipChatKeys.detail(activeChatId),
        })
      }
      refreshMothershipChatLists(queryClient, organizationId ? { organizationId } : workspaceId)
    },
    [workspaceId, organizationId, scopeKey, queryClient]
  )

  const messagesRef = useRef(messages)
  messagesRef.current = messages

  /**
   * Notify downstream consumers that a turn has ended and, if a
   * follow-up message is queued, kick the dispatcher. Safe to call
   * from both the normal-completion path (`finalize`) and the
   * abort/stop path (`stopGeneration`), which previously short-
   * circuited without notifying — queued messages then sat until the
   * user manually re-sent. Idempotent w.r.t. `onStreamEnd` (one call
   * per terminal transition); the dispatcher itself de-dupes.
   */
  const notifyTurnEnded = useCallback(
    (options: { error: boolean; skipQueueDispatch?: boolean }) => {
      void resolvePendingSteersRef.current(chatKeyRef.current)
      const queue = useMothershipQueueStore.getState().queues[chatKeyRef.current]
      const hasQueuedFollowUp = !options.error && (queue?.some(holdsPlace) ?? false)
      if (!options.error) {
        const cid = chatIdRef.current
        if (cid && onStreamEndRef.current) {
          onStreamEndRef.current(cid, messagesRef.current)
        }
      }
      if (!options.error && !options.skipQueueDispatch && hasQueuedFollowUp) {
        void enqueueQueueDispatchRef.current({ type: 'send_head' })
      }
      return hasQueuedFollowUp
    },
    []
  )

  const createQueuedMessage = useCallback(
    (
      payload: SendPayload,
      resumeUserMessageId?: string,
      /** The chat the message belongs to, when it is not the one on screen. */
      ownChatId?: string
    ): QueuedMothershipMessage => {
      const id = generateId()
      const shownChatId = selectedChatIdRef.current ?? chatIdRef.current
      const elsewhere = ownChatId !== undefined && ownChatId !== shownChatId
      const handoffChatId = elsewhere ? ownChatId : shownChatId
      const cachedActiveStreamId = handoffChatId
        ? queryClient.getQueryData<MothershipChatHistory>(mothershipChatKeys.detail(handoffChatId))
            ?.activeStreamId
        : undefined
      const supersededStreamId =
        (elsewhere
          ? null
          : streamIdRef.current ||
            activeTurnRef.current?.userMessageId ||
            locallyTerminalStreamIdRef.current) ||
        cachedActiveStreamId ||
        null

      return {
        id,
        ...sendPayload(payload),
        ...(resumeUserMessageId ? { resumeUserMessageId } : {}),
        ...(supersededStreamId || handoffChatId
          ? {
              queuedSendHandoff: {
                id,
                ...(handoffChatId ? { chatId: handoffChatId } : {}),
                supersededStreamId,
              },
            }
          : {}),
      }
    },
    [queryClient]
  )

  const finalize = useCallback(
    (options?: FinalizeOptions) => {
      const isError = !!options?.error
      if (isError) {
        const blocks = streamingBlocksRef.current
        if (finalizeResidualToolCalls(blocks, 'error')) {
          const assistantId =
            activeTurnRef.current?.assistantMessageId ??
            (streamIdRef.current ? getLiveAssistantMessageId(streamIdRef.current) : undefined)
          const activeChatId = options?.targetChatId ?? chatIdRef.current
          if (assistantId && activeChatId) {
            const snapshot = buildAssistantSnapshotMessage({
              id: assistantId,
              ...(streamIdRef.current ? { streamId: streamIdRef.current } : {}),
              content: streamingContentRef.current,
              contentBlocks: blocks,
              ...(streamRequestIdRef.current ? { requestId: streamRequestIdRef.current } : {}),
            })
            upsertChatHistory(activeChatId, (current) => ({
              ...current,
              messages: current.messages.map((message) =>
                message.id === assistantId ? snapshot : message
              ),
            }))
          } else if (assistantId) {
            setPendingMessages((prev) =>
              prev.map((message) =>
                message.id === assistantId ? { ...message, contentBlocks: [...blocks] } : message
              )
            )
          }
        }
      }
      const queue = useMothershipQueueStore.getState().queues[chatKeyRef.current]
      const hasQueuedFollowUp = !isError && (queue?.some(holdsPlace) ?? false)
      const completedChatId = options?.targetChatId ?? chatIdRef.current
      if (!isError && !hasQueuedFollowUp && completedChatId) {
        void getDesktopBridge()?.settings?.notify({
          title: 'Task complete',
          body: 'Sim finished responding.',
          route:
            notificationRouteRef.current ??
            (organizationId
              ? `/o/${organizationId}/chat/${completedChatId}`
              : `/workspace/${workspaceId}/chat/${completedChatId}`),
        })
      }
      reconcileTerminalPreviewSessions()
      const completedActivityTracker = resourceActivityTrackerRef.current
      if (completedActivityTracker?.generation === streamGenRef.current) {
        clearResourceActivity(completedActivityTracker, true)
      }
      const terminalStreamId =
        options?.streamTerminal !== false
          ? (streamIdRef.current ?? activeTurnRef.current?.userMessageId ?? undefined)
          : undefined
      if (options?.streamTerminal !== false) {
        locallyTerminalStreamIdRef.current = terminalStreamId
      }
      const completed =
        terminalStreamId && completedChatId
          ? snapshotLiveTurn(completedChatId, terminalStreamId)
          : null
      updateCompletedTurn(completed)
      clearActiveTurn()
      setTransportIdle()
      abortControllerRef.current = null
      invalidateChatQueries({
        includeDetail: !hasQueuedFollowUp,
        ...(options?.targetChatId ? { targetChatId: options.targetChatId } : {}),
      })
      if (terminalStreamId && completedChatId && (!isError || completed)) {
        void awaitPersistedTurn(completedChatId, terminalStreamId, completed !== null)
      }
      notifyTurnEnded({ error: isError })
    },
    [
      awaitPersistedTurn,
      clearResourceActivity,
      clearActiveTurn,
      invalidateChatQueries,
      notifyTurnEnded,
      reconcileTerminalPreviewSessions,
      setTransportIdle,
      updateCompletedTurn,
      upsertChatHistory,
      queryClient,
      workspaceId,
    ]
  )
  finalizeRef.current = finalize

  const startSendMessage = useCallback(
    async (
      message: string,
      fileAttachments?: FileAttachmentForApi[],
      suppliedContexts?: ChatContext[],
      options?: StartSendMessageOptions
    ): Promise<StartSendMessageResult> => {
      options = { ...options, requestMode: options?.requestMode ?? requestModeRef.current }
      const contexts = suppliedContexts?.map((context) =>
        context.kind === 'table' &&
        !context.currentView &&
        tableViewContextsRef.current.views.has(context.tableId)
          ? { ...context, currentView: tableViewContextsRef.current.views.get(context.tableId) }
          : context
      )

      if ((!message.trim() && !fileAttachments?.length) || !scopeKey) return false
      if (chatPlanRequired) return false
      const { onOptimisticSendApplied } = options ?? {}
      const pendingStop = options?.pendingStop ?? pendingStopPromiseRef.current
      let queuedSendHandoff = options?.queuedSendHandoff
      const pendingStopStreamId = pendingStop
        ? locallyTerminalStreamIdRef.current ||
          queuedSendHandoff?.supersededStreamId ||
          streamIdRef.current ||
          activeTurnRef.current?.userMessageId
        : undefined
      if (pendingStop && queuedSendHandoff) {
        queuedSendHandoff = {
          ...queuedSendHandoff,
          supersededStreamId: pendingStopStreamId ?? null,
          stopRequired: true,
        }
      }
      /** Whether this send follows a Stop of the turn before it, rather than just queueing behind it. */
      const followsStop = Boolean(pendingStop || queuedSendHandoff?.stopRequired)
      /** The queue this send came from, followed if a new chat's queue moves to its chat. */
      const entryChatKey = chatKeyRef.current

      let consumedByTranscript = false
      let sendReachedServer = false
      /** The POST itself failed at the network layer, as opposed to anything around it. */
      let postFailedAtNetwork = false

      setError(null)
      setTransportStreaming()

      /* A retry of a withdrawn send reuses its id so the server deduplicates
         the two attempts; anything else mints a fresh one. */
      const reusedId = options?.resumeUserMessageId
      const userMessageId = reusedId ?? generateId()
      /* Whether the server may already hold `userMessageId`: the one fact that keeps a
         queued message from being edited into a second turn. A reused id may have been
         sent before, unless its entry knows the server refused it; a fresh id is unsent
         until its POST goes out. Only the server refusing the id clears it again
         (within the 1-hour claim TTL a retry of an admitted id is answered as a
         duplicate, never refused). It rides the stored handoff and every withdrawal. */
      let admissionUnknown = reusedId !== undefined && options?.admissionUnknown !== false
      const assistantId = getLiveAssistantMessageId(userMessageId)

      const storedAttachments: PersistedFileAttachment[] | undefined =
        fileAttachments && fileAttachments.length > 0
          ? fileAttachments.map((f) => ({
              id: f.id,
              key: f.key,
              filename: f.filename,
              media_type: f.media_type,
              size: f.size,
            }))
          : undefined

      let requestChatId =
        queuedSendHandoff?.chatId ?? selectedChatIdRef.current ?? chatIdRef.current
      // Read before the composer can unmount. Sent only when picked; otherwise the server
      // uses the chat's stored pick or the default.
      const effortStore = useMothershipEffortStore.getState()
      const effortChoice =
        options?.requestMode === 'assistant'
          ? undefined
          : requestChatId
            ? (effortStore.chatEfforts[requestChatId]?.effort ??
              queryClient.getQueryData<MothershipChatHistory>(
                mothershipChatKeys.detail(requestChatId)
              )?.effort)
            : effortStore.newChatEffort
      /* Moves the new-chat pick onto the chat a send opened and saves it there unless it is
         the pick this send's admission stored. A pick changed while the send was pending,
         or a chat an earlier attempt opened with an unknown pick, gets the latest one. */
      const adoptNewChatEffort = (chatId: string, admittedThisSend: boolean) => {
        if (options?.requestMode === 'assistant') return
        const store = useMothershipEffortStore.getState()
        const latestChoice = store.newChatEffort ?? effortChoice
        if (!latestChoice) return
        store.adoptNewChatEffort(chatId, latestChoice)
        if (!admittedThisSend || latestChoice !== effortChoice)
          saveMothershipChatEffort(queryClient, chatId, latestChoice)
      }
      const payload = sendPayload({
        content: message,
        fileAttachments,
        contexts,
        requestMode: options?.requestMode,
        assistantSearch: options?.assistantSearch,
        assistantSearchLevel: options?.assistantSearchLevel,
      })
      const writeQueuedSendHandoff = (chatId?: string) => {
        if (!queuedSendHandoff) return
        if (!chatId && !queuedSendHandoff.supersededStreamId) return
        const { content, ...payloadFields } = payload
        writeQueuedSendHandoffState({
          id: queuedSendHandoff.id,
          ...(chatId ? { chatId } : {}),
          workspaceId,
          organizationId,
          supersededStreamId: queuedSendHandoff.supersededStreamId,
          ...(queuedSendHandoff.stopRequired ? { stopRequired: true } : {}),
          admissionUnknown,
          userMessageId,
          message: content,
          ...payloadFields,
          requestedAt: Date.now(),
        })
      }
      if (queuedSendHandoff) {
        writeQueuedSendHandoff(queuedSendHandoff.chatId)
      }
      const messageContexts: ChatMessageContext[] | undefined = contexts?.map((context) => ({
        ...context,
        ...(context.kind === 'table'
          ? {
              viewId:
                (context.currentView ? context.currentView.viewId : context.viewId) ?? undefined,
            }
          : {}),
      }))
      const cachedUserMsg: PersistedMessage = {
        id: userMessageId,
        streamId: userMessageId,
        role: 'user' as const,
        requestMode: options?.requestMode ?? 'agent',
        content: message,
        timestamp: new Date().toISOString(),
        ...(storedAttachments && { fileAttachments: storedAttachments }),
        ...(messageContexts && messageContexts.length > 0 ? { contexts: messageContexts } : {}),
      }
      pendingUserMsgRef.current = cachedUserMsg

      const userAttachments = storedAttachments?.map((f) => ({
        id: f.id,
        filename: f.filename,
        media_type: f.media_type,
        size: f.size,
        previewUrl: getMothershipAttachmentPreviewUrl(f),
      }))

      const optimisticUserMessage: ChatMessage = {
        id: userMessageId,
        streamId: userMessageId,
        role: 'user',
        requestMode: options?.requestMode ?? 'agent',
        content: message,
        attachments: userAttachments,
        fileAttachments,
        ...(messageContexts && messageContexts.length > 0 ? { contexts: messageContexts } : {}),
      }
      const optimisticAssistantMessage: ChatMessage = {
        id: assistantId,
        streamId: userMessageId,
        role: 'assistant',
        requestMode: options?.requestMode ?? 'agent',
        content: '',
        contentBlocks: [],
      }

      const cancelledQuery = requestChatId
        ? queryClient.cancelQueries({ queryKey: mothershipChatKeys.detail(requestChatId) })
        : Promise.resolve()

      const applyOptimisticSend = () => {
        const completed = completedTurnRef.current
        const assistantSnapshot = buildAssistantSnapshotMessage({
          id: assistantId,
          streamId: userMessageId,
          content: '',
          contentBlocks: [],
        })
        if (requestChatId) {
          upsertChatHistory(requestChatId, (current) => ({
            ...current,
            resources: current.resources.filter((resource) => resource.id !== 'streaming-file'),
            messages: [
              ...(completed && completed.chatId === requestChatId
                ? retainCompletedTurn(current.messages, completed)
                : current.messages
              ).filter(
                (persistedMessage) =>
                  persistedMessage.id !== userMessageId && persistedMessage.id !== assistantId
              ),
              cachedUserMsg,
              assistantSnapshot,
            ],
            activeStreamId: userMessageId,
          }))
        }
        updateCompletedTurn(null)

        setPendingMessages((prev) => {
          const nextMessages = prev.filter((m) => m.id !== userMessageId && m.id !== assistantId)
          return [...nextMessages, optimisticUserMessage, optimisticAssistantMessage]
        })
      }

      const rollbackOptimisticSend = () => {
        if (requestChatId) {
          upsertChatHistory(requestChatId, (current) => ({
            ...current,
            messages: current.messages.filter(
              (persistedMessage) =>
                persistedMessage.id !== userMessageId && persistedMessage.id !== assistantId
            ),
            activeStreamId:
              current.activeStreamId === userMessageId ? null : current.activeStreamId,
          }))
        }

        setPendingMessages((prev) =>
          prev.filter(
            (pendingMessage) =>
              pendingMessage.id !== userMessageId && pendingMessage.id !== assistantId
          )
        )
      }

      /**
       * A refused message is not in its chat's transcript, so it goes back to the queue for the
       * user to send again. A server error can come after the message got in, so its resend is
       * checked against the transcript.
       */
      const refusedSend = (status: number): WithdrawnSendResult => ({
        userMessageId,
        reason: 'failed',
        admissionUnknown: status >= 500,
      })

      let gen: number | undefined
      let streamTargetChatId: string | undefined
      let admission: PendingChatAdmission | undefined
      let resolveAdmission: ((chatId: string | undefined) => void) | undefined
      const beginSend = () => {
        cancelReconnectRecheck()
        gen = ++streamGenRef.current
        locallyTerminalStreamIdRef.current = undefined
        streamIdRef.current = userMessageId
        lastCursorRef.current = '0'
        resetStreamingBuffers()
        activeTurnRef.current = {
          userMessageId,
          assistantMessageId: assistantId,
          optimisticUserMessage,
          optimisticAssistantMessage,
          pendingChatKey: pendingChatKeyRef.current,
          desktopScopeId: desktopScopeIdRef.current,
        }
        const controller = new AbortController()
        abortControllerRef.current = controller
        admission = {
          userMessageId,
          chatKey: chatKeyRef.current,
          controller,
          settled: new Promise((resolve) => {
            resolveAdmission = resolve
          }),
          send: { ...payload, userMessageId },
        }
        pendingChatAdmissionRef.current = admission
      }
      /** Publish identity before any asynchronous preparation, including query cancellation. */
      if (!pendingStop && !queuedSendHandoff?.stopRequired) beginSend()
      applyOptimisticSend()
      onOptimisticSendApplied?.()
      consumedByTranscript = true

      const sendToken = Symbol('send')
      inFlightSends.add(sendToken)
      try {
        if (pendingStop || queuedSendHandoff?.stopRequired) {
          try {
            if (pendingStop) {
              await pendingStop
            } else {
              const predecessor = queuedSendHandoff?.supersededStreamId
              if (!predecessor) throw new Error("Couldn't identify previous response")
              const stopped = await requestJson(mothershipChatAbortContract, {
                keepalive: true,
                signal: createTimeoutSignal(STOP_REQUEST_TIMEOUT_MS),
                headers: {},
                body: {
                  streamId: predecessor,
                  ...(organizationId ? { organizationId } : { workspaceId }),
                  ...(requestChatId ? { chatId: requestChatId } : {}),
                },
              })
              if (!stopped.settled) throw new Error('The previous response is still stopping')
            }
            /* The user left this chat, or the surface, while the Stop settled. The message
               goes back to its own chat's queue rather than out into whatever is shown now. */
            if (!surfaceMountedRef.current || liveQueueKey(entryChatKey) !== chatKeyRef.current) {
              rollbackOptimisticSend()
              return { userMessageId, reason: 'stop-failed', admissionUnknown }
            }
            if (queuedSendHandoff) {
              queuedSendHandoff = { ...queuedSendHandoff, stopRequired: false }
              writeQueuedSendHandoff(requestChatId)
            }
            if (!requestChatId) {
              requestChatId =
                queuedSendHandoff?.chatId ??
                (queuedSendHandoff ? undefined : selectedChatIdRef.current) ??
                chatIdRef.current
              if (!requestChatId && pendingStopStreamId) {
                const resolvedChatId = await resolveChatIdForStream(pendingStopStreamId, {
                  preferExistingChatId: false,
                })
                if (resolvedChatId) {
                  if (!selectedChatIdRef.current || selectedChatIdRef.current === resolvedChatId) {
                    adoptResolvedChatId(resolvedChatId, { replaceHomeHistory: true })
                  }
                  requestChatId = resolvedChatId
                }
              }
              if (requestChatId) {
                writeQueuedSendHandoff(requestChatId)
              }
            }
            if ((queuedSendHandoff || pendingStopStreamId) && !requestChatId) {
              throw new Error('Cannot send queued message until the active chat is known')
            }
            if (
              queuedSendHandoff &&
              requestChatId &&
              selectedChatIdRef.current &&
              selectedChatIdRef.current !== requestChatId
            ) {
              throw new Error('Queued message was restored because the selected chat changed')
            }
            if (requestChatId) {
              await queryClient.cancelQueries({
                queryKey: mothershipChatKeys.detail(requestChatId),
              })
            }
            applyOptimisticSend()
          } catch (err) {
            if (queuedSendHandoff) {
              clearQueuedSendHandoffClaim(queuedSendHandoff.id)
            }
            rollbackOptimisticSend()
            /* Another send waiting on the same Stop owns the turn that follows it. */
            const ownsTurn = inFlightSends.size === 1
            if (ownsTurn && !streamReaderRef.current && !abortControllerRef.current) {
              clearActiveTurn()
              setTransportIdle()
            }
            setError(chatErrorFrom("Couldn't stop previous response", err))
            /* Nothing was sent. Hand the message back so it stays in its chat's queue
               even if the user has switched chats since the Stop began. */
            return { userMessageId, reason: 'stop-failed', admissionUnknown }
          }
        }

        streamTargetChatId = requestChatId
        if (!admission) beginSend()
        if (!admission || gen === undefined) throw new Error('Send admission was not initialized')
        const abortController = admission.controller
        await cancelledQuery

        const resourceAttachments =
          options?.requestMode === 'assistant'
            ? undefined
            : buildResourceAttachments(
                resourcesRef.current,
                activeResourceIdRef.current,
                desktopScopeIdRef.current,
                tableViewContextsRef.current.views
              )
        const desktopChatCapabilities =
          options?.requestMode === 'assistant'
            ? {}
            : await getDesktopChatCapabilities(desktopScopeIdRef.current)

        admissionUnknown = true
        /** A reload from here on may find the server holding this id. */
        writeQueuedSendHandoff(requestChatId)
        const response = await fetch(apiPathRef.current, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message,
            ...(organizationId ? { organizationId } : { workspaceId }),
            userMessageId,
            createNewChat: !requestChatId,
            ...(requestChatId ? { chatId: requestChatId } : {}),
            ...(fileAttachments && fileAttachments.length > 0 ? { fileAttachments } : {}),
            ...(resourceAttachments ? { resourceAttachments } : {}),
            ...(contexts && contexts.length > 0 ? { contexts } : {}),
            ...(options?.requestMode ? { mode: options.requestMode } : {}),
            ...(options?.assistantSearch ? { assistantSearch: options.assistantSearch } : {}),
            ...(options?.requestMode === 'assistant' && options.assistantSearchLevel
              ? { assistantSearchLevel: options.assistantSearchLevel }
              : {}),
            ...(options?.requestMode !== 'assistant' && workflowIdRef.current
              ? { workflowId: workflowIdRef.current }
              : {}),
            // Desktop-only capabilities (local filesystem tools, browser
            // subagent) — the server gates the features on these flags.
            ...desktopChatCapabilities,
            userTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            ...(effortChoice ? { effort: effortChoice } : {}),
          }),
          signal: abortController.signal,
        }).catch((error: unknown) => {
          postFailedAtNetwork = error instanceof TypeError
          throw error
        })
        sendReachedServer = true
        const admittedChatId = response.ok
          ? (response.headers.get(MOTHERSHIP_CHAT_ID_HEADER) ?? requestChatId)
          : undefined
        resolveAdmission?.(admittedChatId)
        if (pendingChatAdmissionRef.current === admission) pendingChatAdmissionRef.current = null
        /* The user moved on (another chat) while the POST was out. A conflict is still
           handled below: it means the message was not admitted, and must be re-queued
           in its own chat rather than read as a turn this view no longer shows. */
        if (streamGenRef.current !== gen && response.status !== 409) {
          await response.body?.cancel()
          if (response.ok || !requestChatId) return consumedByTranscript
          rollbackOptimisticSend()
          return admission?.stopped ? consumedByTranscript : refusedSend(response.status)
        }
        if (admittedChatId && !requestChatId) {
          adoptNewChatEffort(admittedChatId, true)
          requestChatId = admittedChatId
          streamTargetChatId = admittedChatId
          adoptResolvedChatId(admittedChatId, { replaceHomeHistory: true, invalidateList: true })
          /**
           * The chat's own transcript takes the message over before anything streams into it. The
           * read fills in what only the server knows, such as the chat's mode.
           */
          applyOptimisticSend()
          void queryClient.prefetchQuery({
            ...mothershipChatHistoryQueryOptions(admittedChatId),
            staleTime: 0,
          })
        }

        // Capture for propagation on side-channel calls + non-React
        // tool-completion callbacks (via trace-context singleton).
        const traceparent = response.headers.get('traceparent')
        if (traceparent) {
          streamTraceparentRef.current = traceparent
          setCurrentChatTraceparent(traceparent)
          const traceId = traceparent.split('-')[1] ?? ''
          if (/^[0-9a-f]{32}$/.test(traceId)) {
            try {
              onRequestStartedRef.current?.({ requestId: traceId, userMessageId })
            } catch (callbackError) {
              logger.warn('onRequestStarted callback threw', { error: callbackError })
            }
          }
        }

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}))
          /* Admission refused a turn under a steer a run already applied: the message is in that
             run's turn, so the send is done. Its transcript shows it there once reread. */
          if (
            response.status === 409 &&
            toStringOrNull(toRecordOrNull(errorData)?.code) === INPUT_APPLIED_CODE
          ) {
            rollbackOptimisticSend()
            if (queuedSendHandoff) clearQueuedSendHandoffState(queuedSendHandoff.id)
            if (streamGenRef.current === gen) {
              streamGenRef.current++
              abortController.abort('send_conflict:input_applied')
              abortControllerRef.current = null
              clearActiveTurn()
              setTransportIdle()
              notifyTurnEnded({ error: false })
            }
            if (requestChatId) {
              void queryClient.invalidateQueries({
                queryKey: mothershipChatKeys.detail(requestChatId),
                exact: true,
              })
            }
            return true
          }
          if (response.status === 409) {
            /* A deduplicated send always names itself; a chat busy with another
               turn names that turn, or nothing when its stream id is unreadable. */
            const conflictStreamId =
              typeof errorData.activeStreamId === 'string' ? errorData.activeStreamId : undefined
            /** Whether this view still shows the send; otherwise only its own chat changes. */
            const viewOnSend = streamGenRef.current === gen
            const supersededStreamId = queuedSendHandoff?.supersededStreamId ?? pendingStopStreamId
            if (
              followsStop &&
              supersededStreamId &&
              conflictStreamId === supersededStreamId &&
              conflictStreamId !== userMessageId
            ) {
              rollbackOptimisticSend()
              if (streamGenRef.current === gen) {
                streamGenRef.current++
                abortController.abort('queued_handoff:superseded_conflict')
                abortControllerRef.current = null
                clearActiveTurn()
                setTransportIdle()
              }
              if (viewOnSend)
                setError({
                  title: "Couldn't send queued message",
                  description:
                    'The previous response is still stopping. Your message is back in the queue',
                })
              return { userMessageId, reason: 'stop-failed', admissionUnknown: false }
            }
            /** Withdraws this refused send so the queue retries it, under the same id, later. */
            const releaseRefusedSend = () => {
              rollbackOptimisticSend()
              if (streamGenRef.current === gen) {
                streamGenRef.current++
                abortController.abort('send_conflict:chat_busy')
                abortControllerRef.current = null
                clearActiveTurn()
                setTransportIdle()
              }
            }
            if (conflictStreamId !== userMessageId) {
              /* Another turn holds the chat: one started in another tab, or one this
                 surface lost track of. This message was not admitted (the server
                 released its id), so it goes back to the queue under the same id. The
                 queue drains only while the chat is idle, so the chat records the turn
                 the refusal names before the message is handed back. */
              releaseRefusedSend()
              /* A send the user stopped before it got in is done: it is not retried. */
              if (admission?.stopped) return consumedByTranscript
              if (requestChatId && conflictStreamId) {
                upsertChatHistory(requestChatId, (current) => ({
                  ...current,
                  activeStreamId: conflictStreamId,
                }))
              }
              /* Attach to the turn that holds the chat: recovery reads the chat once and
                 shows its running turn, and the message is retried after that turn ends.
                 A view that moved to another chat leaves it to load fresh when reopened. */
              if (viewOnSend) void recoverActiveStreamRef.current('busy_refusal')
              else if (requestChatId)
                void queryClient.invalidateQueries({
                  queryKey: mothershipChatKeys.detail(requestChatId),
                  exact: true,
                  refetchType: 'none',
                })
              /* Only the chat lock refuses without naming this id. Admission's
                 "superseded" conflict, where another attempt took this id's claim and may
                 admit it, is answered as a duplicate naming this id instead. */
              return { userMessageId, reason: 'busy', admissionUnknown: false }
            }
            /* "Already sent" with no stream for it means the earlier attempt is still
               in flight on the server (or died before starting a turn), not that a turn
               ran: reattaching would read the missing stream as finished and drop the
               message. Retry it later like a busy refusal; the server's claim settles.
               This is checked before adopting the chat the answer names, so a retried
               message stays under the key it was sent from. A lookup that fails for
               another reason proves nothing either way, so it is retried on purpose; that
               includes the lookup's own timeout abort, which leaves this send's signal
               untouched. The server deduplicates the retry by id. Only an abort of this
               send itself (Stop, or the user moving on) is not retried. */
            const dedupedStreamExists = await fetchStreamBatch(
              conflictStreamId,
              '0',
              abortController.signal
            ).then(
              () => true,
              (error: unknown) => !isStreamGoneError(error) && abortController.signal.aborted
            )
            if (!dedupedStreamExists) {
              releaseRefusedSend()
              if (admission?.stopped) return consumedByTranscript
              return { userMessageId, reason: 'busy', admissionUnknown }
            }
            /** The user may have moved on (another chat, another send) during the check. */
            if (streamGenRef.current !== gen) return consumedByTranscript
            /* A send deduplicated against an earlier attempt comes back naming
               the chat that attempt opened. Adopting it here spares a chatless
               surface the stream-to-chat lookup and puts the user in the right
               chat before the reconnect below replays it. */
            const conflictChatId =
              typeof errorData.chatId === 'string' ? errorData.chatId : undefined
            if (conflictChatId && !streamTargetChatId) {
              adoptNewChatEffort(conflictChatId, false)
              adoptResolvedChatId(conflictChatId, {
                replaceHomeHistory: true,
                invalidateList: true,
              })
              streamTargetChatId = conflictChatId
            }
            streamIdRef.current = conflictStreamId
            const succeeded = await retryReconnect({
              streamId: conflictStreamId,
              assistantId,
              gen,
              ...(streamTargetChatId ? { targetChatId: streamTargetChatId } : {}),
            })
            if (succeeded) return consumedByTranscript
            if (streamGenRef.current === gen) {
              finalize({
                error: true,
                /** The deduplicated turn is still running, so a later return must re-attach to it. */
                streamTerminal: false,
                ...(streamTargetChatId ? { targetChatId: streamTargetChatId } : {}),
              })
            }
            return consumedByTranscript
          }
          rollbackOptimisticSend()
          /** An explicit rejection never admitted a run, so there is nothing to reconnect. */
          setError({
            title: "Couldn't send message",
            description: typeof errorData.error === 'string' ? errorData.error : undefined,
          })
          finalize({
            error: true,
            /** The turn may be running after a server error, so this view stays free to attach to it. */
            streamTerminal: response.status < 500,
            ...(streamTargetChatId ? { targetChatId: streamTargetChatId } : {}),
          })
          /** Back to its queue, a new chat's included, for the user to send again or remove. */
          return refusedSend(response.status)
        }

        if (queuedSendHandoff) {
          clearQueuedSendHandoffState(queuedSendHandoff.id)
        }

        if (!response.body) throw new Error('No response body')

        const streamResult = await processSSEStream(response.body.getReader(), assistantId, gen, {
          ...(response.headers.get(MOTHERSHIP_DESKTOP_EXECUTOR_HEADER) === 'device'
            ? { desktopToolsOnDevice: true }
            : {}),
          ...(streamTargetChatId ? { targetChatId: streamTargetChatId } : {}),
        })
        if (streamGenRef.current === gen) {
          if (streamResult.sawStreamError) {
            finalize({
              error: true,
              ...(streamTargetChatId ? { targetChatId: streamTargetChatId } : {}),
            })
            return consumedByTranscript
          }

          // A live SSE `complete` event is already terminal. Finalize immediately so follow-up
          // sends do not get spuriously queued behind an already-finished response.
          if (streamResult.sawComplete) {
            finalize({
              ...(streamTargetChatId ? { targetChatId: streamTargetChatId } : {}),
            })
            return consumedByTranscript
          }

          await resumeOrFinalize({
            streamId: streamIdRef.current || userMessageId,
            assistantId,
            gen,
            afterCursor: lastCursorRef.current || '0',
            signal: abortController.signal,
            ...(streamTargetChatId ? { targetChatId: streamTargetChatId } : {}),
          })
          if (streamGenRef.current === gen && sendingRef.current) {
            finalize({
              ...(streamTargetChatId ? { targetChatId: streamTargetChatId } : {}),
            })
          }
        }
      } catch (err) {
        const sendAbortSignal = admission?.controller.signal
        /* fetch rejects with the RAW abort reason (here a plain string) when
           its signal was aborted with abort(reason) — an `err.name` check alone
           misses those, so abort detection also consults the signal itself. */
        const sendWasAborted =
          (err instanceof Error && err.name === 'AbortError') || sendAbortSignal?.aborted === true
        if (sendWasAborted) {
          if (sendAbortSignal?.reason === 'unmount:client_cleanup' && !sendReachedServer) {
            /* A remount ran the unmount cleanup before this send's response
               arrived — a chat-route `key` change, or StrictMode's dev
               double-mount. Nothing was rendered from it, so withdraw the
               optimistic pair and report the message id, which a retry reuses.

               The request itself may well have been accepted: the route never
               reads `request.signal`, so it runs to completion regardless of
               the abort. Reusing the id is what makes the retry safe — the
               server deduplicates it against that turn instead of billing
               another one. */
            rollbackOptimisticSend()
            return { userMessageId, reason: 'withdrawn', admissionUnknown }
          }
          return consumedByTranscript
        }
        if (isStreamSchemaValidationError(err)) {
          setError(chatErrorFrom("Couldn't get response", err))
          if (gen !== undefined && streamGenRef.current === gen) {
            finalize({
              error: true,
              ...(streamTargetChatId ? { targetChatId: streamTargetChatId } : {}),
            })
          }
          return consumedByTranscript
        }

        if (!sendReachedServer) {
          /* The POST got no answer, so nothing shows the server admitted it, and a
             stream that was never opened reads as finished. Hand the message back
             under the same id: if the server did admit it, the retry deduplicates
             and the chat's own recovery shows the running turn. */
          rollbackOptimisticSend()
          if (gen !== undefined && streamGenRef.current === gen) {
            streamGenRef.current++
            admission?.controller.abort('send_unreachable:no_response')
            abortControllerRef.current = null
            clearActiveTurn()
            setTransportIdle()
          }
          /* The user stopped it before any answer came; the Stop recorded it, so it is not retried. */
          if (admission?.stopped) return consumedByTranscript
          /* Read now, not at send time: a browser that has gone offline fires
             `online` once it returns, and one that is online already never will.
             Only a network failure is retried on a timer; any other error would
             fail the same way each time. */
          const retryLater = postFailedAtNetwork && navigator.onLine
          setError(
            postFailedAtNetwork
              ? {
                  title: "Couldn't send message",
                  description: `Sim couldn't be reached. ${
                    retryLater ? 'Retrying' : "It will send when you're back online"
                  }`,
                }
              : chatErrorFrom("Couldn't send message", err)
          )
          return {
            userMessageId,
            reason: retryLater ? 'unreachable' : 'offline',
            admissionUnknown,
          }
        }

        /* The message was sent and its reply broke off. A reconnect that fails says why
           itself, so this only speaks for a turn it had no stream to reconnect to. */
        const activeStreamId = streamIdRef.current
        if (activeStreamId && gen !== undefined && streamGenRef.current === gen) {
          const succeeded = await retryReconnect({
            streamId: activeStreamId,
            assistantId,
            gen,
            ...(streamTargetChatId ? { targetChatId: streamTargetChatId } : {}),
          })
          if (succeeded) return consumedByTranscript
        } else if (gen !== undefined && streamGenRef.current === gen) {
          setError(RECONNECT_TAIL_ERROR)
        }

        if (gen !== undefined && streamGenRef.current === gen) {
          finalize({
            error: true,
            streamTerminal: false,
            ...(streamTargetChatId ? { targetChatId: streamTargetChatId } : {}),
          })
        }
        return consumedByTranscript
      } finally {
        inFlightSends.delete(sendToken)
        resolveAdmission?.(undefined)
        if (pendingChatAdmissionRef.current === admission) pendingChatAdmissionRef.current = null
      }
      return consumedByTranscript
    },
    [
      workspaceId,
      organizationId,
      scopeKey,
      chatPlanRequired,
      queryClient,
      upsertChatHistory,
      cancelReconnectRecheck,
      processSSEStream,
      finalize,
      resumeOrFinalize,
      retryReconnect,
      fetchStreamBatch,
      clearActiveTurn,
      resetStreamingBuffers,
      updateCompletedTurn,
      resolveChatIdForStream,
      adoptResolvedChatId,
      setTransportIdle,
      setTransportStreaming,
      notifyTurnEnded,
    ]
  )
  /**
   * Hands a send the unmount cleanup withdrew to whatever chat surface comes
   * next: the live replacement's listener when one is mounted, else a one-shot
   * stored handoff for the next mount. Both lanes carry `userMessageId`, so
   * whoever picks it up retries as the same send rather than a new one.
   */
  const handOffWithdrawnSend = useCallback(
    (send: WithdrawnSend) => {
      /** The unmount already queued it ahead of its follow-ups; see the unmount cleanup. */
      if (withdrawnHeldAtUnmountRef.current?.delete(send.userMessageId)) return
      const payload = sendPayload(send)
      if (sendMothershipMessage(payload, send.userMessageId)) return
      const { content, ...payloadFields } = payload
      MothershipHandoffStorage.store(
        { message: content, ...payloadFields, resumeUserMessageId: send.userMessageId },
        organizationId ? { organizationId } : workspaceId!
      )
    },
    [workspaceId, organizationId]
  )

  const sendMessage = useCallback(
    async (
      message: string,
      fileAttachments?: FileAttachmentForApi[],
      contexts?: ChatContext[],
      options?: SendMessageOptions
    ) => {
      if ((!message.trim() && !fileAttachments?.length) || !scopeKey) return
      if (chatPlanRequired) {
        useChatPlanModalStore.getState().open(workspaceId)
        return
      }

      const queueStore = useMothershipQueueStore.getState()
      const activeChatKey = chatKeyRef.current
      const editingId = queueStore.editing[activeChatKey] ?? null

      // Edit-in-place: replace at the original index. If the slot was already
      // dispatched mid-edit (UI-guard race), fall through to a tail-append.
      if (editingId) {
        const existing = queueStore.queues[activeChatKey]?.find((m) => m.id === editingId)
        if (existing) {
          queueStore.replaceAt(activeChatKey, editingId, {
            content: message,
            fileAttachments,
            contexts,
            requestMode: options?.requestMode ?? existing.requestMode,
            assistantSearch: options?.assistantSearch ?? existing.assistantSearch,
            assistantSearchLevel: options?.assistantSearchLevel ?? existing.assistantSearchLevel,
          })
          queueStore.setEditing(activeChatKey, null)
          // Resume dispatch if it paused on this slot.
          if (!sendingRef.current && !pendingStopPromiseRef.current) {
            void enqueueQueueDispatchRef.current({ type: 'send_head' })
          }
          return
        }
        queueStore.setEditing(activeChatKey, null)
      }

      // While the agent waits on the user, a message answers that wait instead of queueing. A wait
      // this tab already answered, or one settled before the answer arrived, takes the normal send.
      const waitingCall =
        sendingRef.current && !fileAttachments?.length && !contexts?.length
          ? streamingBlocksRef.current.find(
              (block) =>
                block.toolCall?.name === WAIT_FOR_USER_TOOL &&
                block.toolCall.status === ToolCallStatus.executing &&
                !isWaitForUserAnswered(block.toolCall.id)
            )?.toolCall
          : undefined
      if (waitingCall) {
        const taken = await answerWaitForUser(waitingCall.id, {
          answer: 'message',
          message: message.trim(),
        }).catch((error) => {
          logger.warn('Failed to answer the wait for the user; sending the message instead', {
            toolCallId: waitingCall.id,
            error: toError(error).message,
          })
          return false
        })
        if (taken) return
      }

      options = { ...options, requestMode: options?.requestMode ?? requestModeRef.current }
      const payload = sendPayload({
        content: message,
        fileAttachments,
        contexts,
        requestMode: options.requestMode,
        assistantSearch: options.assistantSearch,
        assistantSearchLevel: options.assistantSearchLevel,
      })

      // An in-flight send drains the queue from `finalize`; a pending stop kicks
      // the dispatcher itself, since nothing else will once the stop settles.
      // A non-empty queue forces queueing even on an idle chat: messages
      // queued while the previous turn streamed must go out first, so a fresh
      // send lands behind them instead of jumping the line in the drain gap
      // after a turn ends.
      /** A steer whose fate is still unknown keeps its place ahead of a new message. */
      const queuedAheadCount = (queueStore.queues[activeChatKey] ?? EMPTY_MESSAGE_QUEUE).filter(
        (queued) => holdsPlace(queued) || (queued.steeredInto && !queued.steerApplied)
      ).length
      if (
        shouldQueueOutgoingMessage(
          Boolean(sendingRef.current || hasPendingChatAdmission()),
          Boolean(pendingStopPromiseRef.current),
          queuedAheadCount
        )
      ) {
        queueStore.enqueue(activeChatKey, createQueuedMessage(payload, options.resumeUserMessageId))
        if (pendingStopPromiseRef.current || (queuedAheadCount > 0 && !sendingRef.current)) {
          void enqueueQueueDispatchRef.current({ type: 'send_head' })
        }
        return
      }

      const result = await startSendMessage(message, fileAttachments, contexts, options)
      if (typeof result !== 'object') return

      /* The send was withdrawn. A chat-bound key is the stable chat id, so
         re-queueing under the key this was sent to is the durable retry, and
         keeps the message in that chat rather than following the user into
         whichever one they opened next. Only a send an unmount withdrew from a
         chatless surface, whose key dies with the mount, goes to the
         cross-surface lanes. */
      /** The new-chat queue may have moved to its chat while the POST was out. */
      const { chatKey: requeueKey, index: requeueIndex } = liveQueuePosition(activeChatKey, [])
      const chatless = requeueKey.startsWith(PENDING_CHAT_KEY_PREFIX)
      if (result.reason === 'withdrawn' && chatless) {
        handOffWithdrawnSend({ ...payload, userMessageId: result.userMessageId })
        return
      }
      /* Back at the head: a direct send only goes out with nothing queued ahead of
         it, so anything queued while its POST was out was written after it. The one
         exception is a held send adopted from a dead mount of this surface in that
         window, which can be older; it lands behind this one. */
      useMothershipQueueStore.getState().insertAt(requeueKey, requeueIndex, {
        ...createQueuedMessage(payload, result.userMessageId, chatless ? undefined : requeueKey),
        ...requeuedFields(result.reason, 0, chatless ? heldSendSurface : undefined),
        admissionUnknown: result.admissionUnknown,
      })
    },
    [
      workspaceId,
      chatPlanRequired,
      createQueuedMessage,
      startSendMessage,
      handOffWithdrawnSend,
      heldSendSurface,
      hasPendingChatAdmission,
    ]
  )
  useEffect(() => {
    if (typeof window === 'undefined') return

    const clearClaim = () => {
      clearQueuedSendHandoffClaim()
    }

    window.addEventListener('pagehide', clearClaim)
    return () => {
      window.removeEventListener('pagehide', clearClaim)
    }
  }, [])
  useEffect(() => {
    if (!scopeKey || sendingRef.current || pendingStopPromiseRef.current) return

    let cancelled = false
    const handoff = readQueuedSendHandoffState()
    if (
      !handoff ||
      handoff.workspaceId !== workspaceId ||
      handoff.organizationId !== organizationId
    )
      return
    if (recoveringQueuedSendHandoffRef.current?.id === handoff.id) return
    const claimRetryDelayMs = queuedSendHandoffClaimRetryDelay(handoff.id)
    if (claimRetryDelayMs !== null) {
      const retryTimer = window.setTimeout(() => {
        setQueuedHandoffRecoveryEpoch((epoch) => epoch + 1)
      }, claimRetryDelayMs)
      return () => window.clearTimeout(retryTimer)
    }

    if (handoff.chatId) {
      if (selectedChatIdRef.current && selectedChatIdRef.current !== handoff.chatId) return
      adoptResolvedChatId(handoff.chatId, { replaceHomeHistory: true })
      return
    }

    if (!handoff.supersededStreamId) return

    const claimOwnerId = writeQueuedSendHandoffClaim(handoff.id)
    recoveringQueuedSendHandoffRef.current = { id: handoff.id, ownerId: claimOwnerId }
    const effectAbortController = new AbortController()
    let shouldRetry = false
    void (async () => {
      const chatId = await resolveChatIdForStream(handoff.supersededStreamId as string, {
        preferExistingChatId: false,
        signal: effectAbortController.signal,
      })
      if (!chatId) {
        shouldRetry = true
        return
      }
      if (cancelled) return
      const currentHandoff = readQueuedSendHandoffState()
      if (
        !currentHandoff ||
        currentHandoff.id !== handoff.id ||
        currentHandoff.workspaceId !== workspaceId ||
        currentHandoff.organizationId !== organizationId ||
        currentHandoff.userMessageId !== handoff.userMessageId ||
        currentHandoff.supersededStreamId !== handoff.supersededStreamId ||
        currentHandoff.chatId ||
        !hasQueuedSendHandoffClaimOwner(handoff.id, claimOwnerId)
      ) {
        return
      }
      writeQueuedSendHandoffState({
        ...currentHandoff,
        chatId,
        requestedAt: Date.now(),
      })
      setQueuedHandoffRecoveryEpoch((epoch) => epoch + 1)
      if (!selectedChatIdRef.current || selectedChatIdRef.current === chatId) {
        adoptResolvedChatId(chatId, { replaceHomeHistory: true, invalidateList: true })
      }
    })()
      .catch((error) => {
        if (error instanceof Error && error.name === 'AbortError') return
        logger.warn('Failed to resolve queued send handoff chat id', {
          handoffId: handoff.id,
          streamId: handoff.supersededStreamId,
          error: toError(error).message,
        })
      })
      .finally(async () => {
        if (
          shouldRetry &&
          !cancelled &&
          recoveringQueuedSendHandoffRef.current?.id === handoff.id &&
          recoveringQueuedSendHandoffRef.current.ownerId === claimOwnerId
        ) {
          const currentHandoff = readQueuedSendHandoffState()
          if (currentHandoff?.id === handoff.id && !currentHandoff.chatId) {
            const resolveAttempts = (currentHandoff.resolveAttempts ?? 0) + 1
            writeQueuedSendHandoffState({ ...currentHandoff, resolveAttempts })
            try {
              await sleepWithAbort(
                queuedSendHandoffResolveRetryDelay(resolveAttempts),
                effectAbortController.signal
              )
            } catch (error) {
              if (error instanceof Error && error.name === 'AbortError') return
              logger.warn('Failed to back off queued send handoff recovery', {
                handoffId: handoff.id,
                error: toError(error).message,
              })
              return
            }
            if (
              !cancelled &&
              recoveringQueuedSendHandoffRef.current?.id === handoff.id &&
              recoveringQueuedSendHandoffRef.current.ownerId === claimOwnerId
            ) {
              recoveringQueuedSendHandoffRef.current = null
              clearQueuedSendHandoffClaim(handoff.id, claimOwnerId)
              setQueuedHandoffRecoveryEpoch((epoch) => epoch + 1)
            }
            return
          }
        }
        if (
          recoveringQueuedSendHandoffRef.current?.id === handoff.id &&
          recoveringQueuedSendHandoffRef.current.ownerId === claimOwnerId
        ) {
          recoveringQueuedSendHandoffRef.current = null
        }
        clearQueuedSendHandoffClaim(handoff.id, claimOwnerId)
      })
    return () => {
      cancelled = true
      effectAbortController.abort('cleanup:queued_handoff_recovery')
      if (
        recoveringQueuedSendHandoffRef.current?.id === handoff.id &&
        recoveringQueuedSendHandoffRef.current.ownerId === claimOwnerId
      ) {
        recoveringQueuedSendHandoffRef.current = null
      }
      clearQueuedSendHandoffClaim(handoff.id, claimOwnerId)
    }
  }, [
    workspaceId,
    organizationId,
    scopeKey,
    queuedHandoffRecoveryEpoch,
    adoptResolvedChatId,
    resolveChatIdForStream,
  ])
  useEffect(() => {
    if (!scopeKey || !chatHistory || sendingRef.current || pendingStopPromiseRef.current) return

    const handoff = readQueuedSendHandoffState()
    if (!handoff) return
    if (
      handoff.workspaceId !== workspaceId ||
      handoff.organizationId !== organizationId ||
      handoff.chatId !== chatHistory.id
    )
      return
    if (recoveringQueuedSendHandoffRef.current?.id === handoff.id) return
    if (readQueuedSendHandoffClaim() === handoff.id) return

    if (
      chatHistory.activeStreamId === handoff.userMessageId ||
      chatHistory.messages.some((message) => message.id === handoff.userMessageId)
    ) {
      clearQueuedSendHandoffState(handoff.id)
      clearQueuedSendHandoffClaim(handoff.id)
      return
    }

    if (chatHistory.activeStreamId === handoff.supersededStreamId) {
      return
    }

    if (chatHistory.activeStreamId && chatHistory.activeStreamId !== handoff.supersededStreamId) {
      clearQueuedSendHandoffState(handoff.id)
      clearQueuedSendHandoffClaim(handoff.id)
      return
    }

    /** Recovered sends join the queue so dispatch, failure and retry have one owner. */
    useMothershipQueueStore.getState().insertAt(chatHistory.id, 0, {
      id: handoff.id,
      ...sendPayload({ ...handoff, content: handoff.message }),
      ...(handoff.hasUnavailableContexts ? { hasUnavailableContexts: true, hold: 'user' } : {}),
      queuedSendHandoff: {
        id: handoff.id,
        chatId: handoff.chatId,
        supersededStreamId: handoff.supersededStreamId,
        ...(handoff.stopRequired ? { stopRequired: true } : {}),
      },
      /** The stored record's id is the one this entry goes out under. */
      resumeUserMessageId: handoff.userMessageId,
      ...(handoff.admissionUnknown !== undefined
        ? { admissionUnknown: handoff.admissionUnknown }
        : {}),
    })
    if (handoff.hasUnavailableContexts) toast.info(UNAVAILABLE_QUEUED_CONTEXT_ERROR)
    clearQueuedSendHandoffState(handoff.id)
    clearQueuedSendHandoffClaim(handoff.id)
  }, [workspaceId, organizationId, scopeKey, chatHistory, queuedHandoffRecoveryEpoch, toast])

  const stopGeneration = useCallback(
    async (options?: StopGenerationOptions) => {
      const mode = options?.mode ?? 'normal'
      if (pendingStopPromiseRef.current) {
        if (mode === 'queued-handoff' && pendingStopModeRef.current !== 'queued-handoff') {
          throw new Error('Previous response is already stopping. Queued message was restored')
        }
        return pendingStopPromiseRef.current
      }

      let resolveStopOperation!: () => void
      let rejectStopOperation!: (error: unknown) => void
      const stopOperation = new Promise<void>((resolve, reject) => {
        resolveStopOperation = resolve
        rejectStopOperation = reject
      })
      stopOperation.catch(() => {})
      pendingStopPromiseRef.current = stopOperation
      pendingStopModeRef.current = mode

      const pendingAdmission = hasPendingChatAdmission() ? pendingChatAdmissionRef.current : null
      if (pendingAdmission) pendingAdmission.stopped = true
      const wasSending = sendingRef.current || Boolean(pendingAdmission)
      let activeChatId = chatIdRef.current ?? selectedChatIdRef.current
      const sid =
        streamIdRef.current ||
        activeTurnRef.current?.userMessageId ||
        pendingAdmission?.userMessageId ||
        (activeChatId
          ? queryClient.getQueryData<MothershipChatHistory>(mothershipChatKeys.detail(activeChatId))
              ?.activeStreamId
          : undefined) ||
        undefined

      const activeAssistantMessageId =
        activeTurnRef.current?.assistantMessageId ??
        (sid ? getLiveAssistantMessageId(sid) : undefined)
      const initialStopRequestIdSnapshot = streamRequestIdRef.current
      const initialStopTraceparentSnapshot = streamTraceparentRef.current

      try {
        if (mode === 'queued-handoff' && !activeChatId && !sid) {
          throw new Error('Cannot send queued message until the active chat is known')
        }
      } catch (err) {
        if (pendingStopPromiseRef.current === stopOperation) {
          pendingStopPromiseRef.current = null
          pendingStopModeRef.current = null
        }
        setError(chatErrorFrom("Couldn't stop previous response", err))
        rejectStopOperation(err)
        throw err
      }

      const stopNow = Date.now()
      const stopBlocksSnapshot = streamingBlocksRef.current.map((block) => ({
        ...block,
        ...(block.options ? { options: [...block.options] } : {}),
        ...(block.toolCall ? { toolCall: { ...block.toolCall } } : {}),
        ...(block.endedAt === undefined ? { endedAt: stopNow } : {}),
      }))
      const cachedAssistant = activeChatId
        ? queryClient
            .getQueryData<MothershipChatHistory>(mothershipChatKeys.detail(activeChatId))
            ?.messages.find((message) => message.id === activeAssistantMessageId)
        : undefined
      const stoppedToolCallIds = new Set(
        [...stopBlocksSnapshot, ...(cachedAssistant?.contentBlocks ?? [])].flatMap((block) =>
          block.toolCall ? [block.toolCall.id] : []
        )
      )
      const stopRequestIdSnapshot = streamRequestIdRef.current ?? initialStopRequestIdSnapshot
      const stopTraceparentSnapshot = streamTraceparentRef.current ?? initialStopTraceparentSnapshot

      locallyTerminalStreamIdRef.current = sid
      const stopActivityTracker =
        resourceActivityTrackerRef.current?.generation === streamGenRef.current
          ? resourceActivityTrackerRef.current
          : getResourceActivityTracker(streamGenRef.current, activeChatId)
      captureResourceActivityScope(stopActivityTracker, desktopScopeIdRef.current)
      if (chatIdRef.current) {
        captureResourceActivityScope(
          stopActivityTracker,
          desktopChatScopeId(scopeKey, chatIdRef.current)
        )
      }
      clearResourceActivity(stopActivityTracker, true)
      if (sid) stopDesktopTools(sid, USER_STOP_ABORT_REASON)

      // Establish the stream boundary immediately after synchronous activity
      // settlement. Native cancellation above is deliberately fire-and-forget,
      // so a slow shell cannot delay the server-side abort below.
      const stoppedGeneration = ++streamGenRef.current
      const stoppedTurn = activeChatId && sid ? snapshotLiveTurn(activeChatId, sid) : null
      if (stoppedTurn) {
        updateCompletedTurn({
          ...stoppedTurn,
          assistantMessage: markMessageStopped(stoppedTurn.assistantMessage),
        })
      }
      /** The turn is still running after all, so its live reply takes over from the stopped copy. */
      const releaseStoppedTurn = () => {
        if (stoppedTurn && completedTurnRef.current?.userMessage.id === sid) {
          updateCompletedTurn(null)
        }
        /** The next read must re-attach even when it matches the one taken during the stop. */
        appliedChatHistoryKeyRef.current = undefined
      }
      clearActiveTurn()
      streamReaderRef.current?.cancel().catch(() => {})
      streamReaderRef.current = null
      const stoppedController = abortControllerRef.current
      if (stoppedController !== pendingAdmission?.controller) {
        stoppedController?.abort(USER_STOP_ABORT_REASON)
      }
      abortControllerRef.current = null
      setTransportIdle()
      // The paced reveal may still hold up to a drain-horizon of buffered text;
      // after an explicit Stop it must not keep typing itself out.
      snapAllSmoothText()

      try {
        if (activeChatId) {
          await queryClient.cancelQueries({ queryKey: mothershipChatKeys.detail(activeChatId) })
          upsertChatHistory(activeChatId, (current) => ({
            ...current,
            messages: current.messages.map((message) =>
              activeAssistantMessageId && message.id === activeAssistantMessageId
                ? markMessageStopped(message)
                : message
            ),
          }))
        } else {
          setPendingMessages((prev) =>
            prev.map((msg) => {
              const hasUnsettledTool = msg.contentBlocks?.some((block) =>
                isUnsettledToolState(block.toolCall?.status)
              )
              const hasOpenBlock = msg.contentBlocks?.some((block) => block.endedAt === undefined)
              if (!hasUnsettledTool && !hasOpenBlock) {
                return msg
              }
              const updatedBlocks: ContentBlock[] = (msg.contentBlocks ?? []).map((block) => ({
                ...block,
                ...(block.endedAt === undefined ? { endedAt: stopNow } : {}),
                ...(block.toolCall ? { toolCall: { ...block.toolCall } } : {}),
              }))
              finalizeResidualToolCalls(updatedBlocks, 'cancelled')
              updatedBlocks.push({ type: 'stopped' as const })
              return { ...msg, contentBlocks: updatedBlocks }
            })
          )
        }
      } catch (err) {
        if (sid && locallyTerminalStreamIdRef.current === sid) {
          locallyTerminalStreamIdRef.current = undefined
        }
        releaseStoppedTurn()
        if (pendingStopPromiseRef.current === stopOperation) {
          pendingStopPromiseRef.current = null
          pendingStopModeRef.current = null
        }
        setError(chatErrorFrom("Couldn't stop previous response", err))
        rejectStopOperation(err)
        throw err
      }

      /** Exact tool ownership excludes other chats and independent manual workflow runs. */
      stopRunToolExecutions(stoppedToolCallIds)

      let abortSucceeded = false
      const stopBarrier = (async () => {
        let stopSucceeded = false
        try {
          let resolvedChatId = activeChatId ?? chatIdRef.current
          let abortSettled = false
          const postAbortRequest = async (chatId?: string): Promise<boolean> => {
            if (!sid) return true
            const payload = await requestJson(mothershipChatAbortContract, {
              keepalive: true,
              signal: createTimeoutSignal(STOP_REQUEST_TIMEOUT_MS),
              headers: {
                ...(stopTraceparentSnapshot ? { traceparent: stopTraceparentSnapshot } : {}),
              },
              body: {
                streamId: sid,
                ...(organizationId ? { organizationId } : { workspaceId }),
                ...(chatId ? { chatId } : {}),
              },
            })
            abortSucceeded = true
            return payload.settled
          }
          let abortFailure: unknown
          const abortPromise = sid
            ? postAbortRequest(resolvedChatId).then(
                (settled) => {
                  abortSettled = settled
                },
                (error) => {
                  abortFailure = error
                }
              )
            : Promise.resolve()

          let stopFailure: unknown
          try {
            if (pendingAdmission && pendingAdmission.userMessageId === sid) {
              const admittedChatId = await pendingAdmission.settled
              resolvedChatId ??= admittedChatId
              pendingAdmission.controller.abort(USER_STOP_ABORT_REASON)
            }
            if (!resolvedChatId && sid) {
              resolvedChatId = await resolveChatIdForStream(sid, { preferExistingChatId: false })
              if (!resolvedChatId && mode === 'queued-handoff') {
                throw new Error('Cannot send queued message until the active chat is known')
              }
            }
            if (resolvedChatId) {
              activeChatId = resolvedChatId
              if (
                streamGenRef.current === stoppedGeneration &&
                (!selectedChatIdRef.current || selectedChatIdRef.current === resolvedChatId)
              ) {
                adoptResolvedChatId(resolvedChatId, { replaceHomeHistory: true })
              }
            }

            if (wasSending && resolvedChatId) {
              await persistStoppedResponse({
                chatId: resolvedChatId,
                streamId: sid,
                requestId: stopRequestIdSnapshot,
                traceparent: stopTraceparentSnapshot,
              })
            }
          } catch (err) {
            stopFailure = err
          }

          await abortPromise
          if (sid && !abortSettled) {
            try {
              const retrySettled = await postAbortRequest(resolvedChatId)
              abortSettled = retrySettled
              abortFailure = retrySettled
                ? undefined
                : new Error('The previous response is still stopping')
            } catch (err) {
              abortFailure = err
            }
          }

          if (stopFailure || abortFailure) throw stopFailure ?? abortFailure
          if (wasSending && resolvedChatId) {
            activeChatId = resolvedChatId
          }
          stopSucceeded = true
          if (streamGenRef.current === stoppedGeneration) {
            notifyTurnEnded({ error: false, skipQueueDispatch: mode === 'queued-handoff' })
          }
        } finally {
          invalidateChatQueries({
            includeDetail: mode !== 'queued-handoff' || !stopSucceeded,
            ...(activeChatId ? { targetChatId: activeChatId } : {}),
          })
          if (streamGenRef.current === stoppedGeneration) {
            resetEphemeralPreviewState({ removeStreamingResource: true })
          }
        }
      })()

      try {
        await withinDeadline(() => stopBarrier, Date.now() + STOP_REQUEST_TIMEOUT_MS)
        resolveStopOperation()
      } catch (err) {
        if (sid && !abortSucceeded && locallyTerminalStreamIdRef.current === sid) {
          locallyTerminalStreamIdRef.current = undefined
          releaseStoppedTurn()
        }
        if (activeChatId) {
          invalidateChatQueries()
        }
        if (streamGenRef.current === stoppedGeneration) {
          setError(chatErrorFrom("Couldn't stop previous response", err))
        }
        rejectStopOperation(err)
        throw err
      } finally {
        if (pendingStopPromiseRef.current === stopOperation) {
          pendingStopPromiseRef.current = null
          pendingStopModeRef.current = null
        }
      }
    },
    [
      cancelActiveBrowserTools,
      invalidateChatQueries,
      notifyTurnEnded,
      persistStoppedResponse,
      queryClient,
      resolveChatIdForStream,
      resetEphemeralPreviewState,
      upsertChatHistory,
      adoptResolvedChatId,
      clearResourceActivity,
      clearActiveTurn,
      getResourceActivityTracker,
      hasPendingChatAdmission,
      setTransportIdle,
      workspaceId,
      organizationId,
    ]
  )

  const stopGenerationForUser = useCallback(
    () => stopGeneration().catch(() => {}),
    [stopGeneration]
  )

  const dispatchQueuedMessage = useCallback(
    async (
      msg: QueuedMothershipMessage,
      options: {
        epoch: number
        pendingStop?: Promise<void> | null
        queuedSendHandoff?: QueuedSendHandoffSeed
        /** Send now: a Stop it waited on that fails leaves it for the user, not the drain. */
        sentByUser?: boolean
      }
    ) => {
      if (queuedMessageDispatchIds.has(msg.id)) {
        return
      }
      queuedMessageDispatchIds.add(msg.id)

      const dispatchChatKey = chatKeyRef.current
      const queueAtStart =
        useMothershipQueueStore.getState().queues[dispatchChatKey] ?? EMPTY_MESSAGE_QUEUE
      const startIndex = queueAtStart.findIndex((queued) => queued.id === msg.id)
      /** What was queued ahead of it, which it goes back behind if it is restored. */
      let aheadIds = queueAtStart.slice(0, Math.max(0, startIndex)).map((queued) => queued.id)
      if (startIndex === -1) {
        queuedMessageDispatchIds.delete(msg.id)
        return
      }

      setDispatchingHeadId(msg.id)

      let removedFromQueue = false
      const removeQueuedMessage = () => {
        if (removedFromQueue || options.epoch !== queueDispatchEpochRef.current) {
          return
        }
        removedFromQueue = true
        useMothershipQueueStore.getState().remove(liveQueueKey(dispatchChatKey), msg.id)
      }

      /* What actually went out. `msg` is the snapshot from when the dispatch was
         scheduled; the send below uses the re-read live entry, so recovery
         tracks that rather than assuming the two still match. */
      let dispatched = msg
      const restoreQueuedMessage = (
        handoff?: QueuedSendHandoffSeed,
        withdrawn?: WithdrawnSendResult
      ) => {
        /* The send may have waited on a Stop that saw the new chat's first message
           admitted, which moved this queue to that chat. */
        const { chatKey: restoreKey, index: restoreIndex } = liveQueuePosition(
          dispatchChatKey,
          aheadIds
        )
        const chatless = restoreKey.startsWith(PENDING_CHAT_KEY_PREFIX)
        const savedHandoff = readQueuedSendHandoffState()
        /** The id it went out under: the withdrawal's, else its stored handoff record's. */
        const restoredRequestId =
          withdrawn?.userMessageId ??
          (savedHandoff?.id === msg.id ? savedHandoff.userMessageId : undefined)
        const retainedHandoff =
          savedHandoff?.id === msg.id
            ? {
                id: savedHandoff.id,
                chatId: savedHandoff.chatId,
                supersededStreamId: savedHandoff.supersededStreamId,
                stopRequired: savedHandoff.stopRequired,
              }
            : handoff
        clearQueuedSendHandoffClaim(msg.id)
        if (!removedFromQueue) {
          return
        }
        /* A withdrawn send was never admitted, so it goes back to its chat's queue
           even when the user has moved on since its dispatch started. The exception
           is a held Stop handoff whose surface unmounted: its stored handoff is the
           recovery, and the next mount of its chat resumes the Stop and the send. */
        const epochMoved = options.epoch !== queueDispatchEpochRef.current
        if (
          epochMoved &&
          (!withdrawn || (withdrawn.reason === 'stop-failed' && !surfaceMountedRef.current))
        ) {
          return
        }
        // If the user explicitly removed this message during dispatch, honor
        // that and don't re-insert on failure.
        if (userRemovedDuringDispatch.delete(msg.id)) {
          clearQueuedSendHandoffState(msg.id)
          return
        }
        /* A chatless surface regenerates its queue key every mount, so a
           restore would strand this under the dead instance's key — hand it to
           the next surface instead. A chat-bound key is the stable chat id, so
           the queue itself is the durable retry. */
        if (withdrawn?.reason === 'withdrawn' && chatless) {
          clearQueuedSendHandoffState(msg.id)
          handOffWithdrawnSend({
            ...sendPayload(dispatched),
            userMessageId: withdrawn.userMessageId,
          })
          return
        }
        /** Once restored, the queue owns recovery; a second handoff reader must not resend it. */
        clearQueuedSendHandoffState(msg.id)
        useMothershipQueueStore.getState().insertAt(restoreKey, restoreIndex, {
          /* Only this outcome's policy applies: what an earlier one set (a hold, a
             retry delay, a surface) must not outlive it. */
          ...withoutRequeueFields(dispatched),
          ...(retainedHandoff ? { queuedSendHandoff: retainedHandoff } : {}),
          ...requeuedFields(
            /* Only the user's own Send now waits on them after a failed Stop. A message the
               drain sent behind a Stop retries like a busy chat, so the queue never stalls. */
            withdrawn?.reason === 'stop-failed' && !options.sentByUser
              ? 'busy'
              : (withdrawn?.reason ?? 'failed'),
            dispatched.retry?.attempt ?? 0,
            chatless ? heldSendSurface : undefined
          ),
          ...(restoredRequestId ? { resumeUserMessageId: restoredRequestId } : {}),
          ...(withdrawn ? { admissionUnknown: withdrawn.admissionUnknown } : {}),
        })
      }

      let activeQueuedSendHandoff: QueuedSendHandoffSeed | undefined =
        options.queuedSendHandoff ?? msg.queuedSendHandoff
      try {
        const queueAtSend =
          useMothershipQueueStore.getState().queues[dispatchChatKey] ?? EMPTY_MESSAGE_QUEUE
        const currentIndex = queueAtSend.findIndex((queued) => queued.id === msg.id)
        if (currentIndex === -1) {
          return
        }
        aheadIds = queueAtSend.slice(0, currentIndex).map((queued) => queued.id)

        // Re-read live: the user may have applied an in-place edit (`replaceAt`)
        // between dispatch scheduling and this send.
        const liveMsg = queueAtSend[currentIndex]
        dispatched = liveMsg
        activeQueuedSendHandoff = options.queuedSendHandoff ?? liveMsg.queuedSendHandoff

        const { content, fileAttachments, contexts, ...sendOptions } = sendPayload(liveMsg)
        const sendResult = await startSendMessage(content, fileAttachments, contexts, {
          ...sendOptions,
          pendingStop: options.pendingStop,
          onOptimisticSendApplied: removeQueuedMessage,
          queuedSendHandoff: activeQueuedSendHandoff,
          ...(liveMsg.resumeUserMessageId
            ? { resumeUserMessageId: liveMsg.resumeUserMessageId }
            : {}),
          ...(liveMsg.admissionUnknown !== undefined
            ? { admissionUnknown: liveMsg.admissionUnknown }
            : {}),
        })

        if (sendResult !== true) {
          restoreQueuedMessage(
            activeQueuedSendHandoff,
            typeof sendResult === 'object' ? sendResult : undefined
          )
        }
      } catch {
        restoreQueuedMessage(activeQueuedSendHandoff)
      } finally {
        setDispatchingHeadId((current) => (current === msg.id ? null : current))
        queuedMessageDispatchIds.delete(msg.id)
        userRemovedDuringDispatch.delete(msg.id)
      }
    },
    [startSendMessage, handOffWithdrawnSend, heldSendSurface]
  )

  /**
   * The resend verdict for a queued message, reading its chat's history fresh
   * only when the message may already be a turn there (`needsResendCheck`).
   */
  const checkResend = useCallback(
    async (chatKey: string, msg: QueuedMothershipMessage): Promise<ResendVerdict> => {
      if (!needsResendCheck(msg) || chatKey.startsWith(PENDING_CHAT_KEY_PREFIX)) return 'send'
      const history = await queryClient
        .fetchQuery({ ...mothershipChatHistoryQueryOptions(chatKey), staleTime: 0 })
        .catch(() => null)
      return resendVerdict(msg, history)
    },
    [queryClient]
  )

  /** Holds back a message the verdict says must wait, or discards one already sent. */
  const applyResendVerdict = useCallback(
    (chatKey: string, msg: QueuedMothershipMessage, verdict: 'wait' | 'drop') => {
      /** Sent by hand meanwhile: that dispatch owns the entry now. */
      if (queuedMessageDispatchIds.has(msg.id)) return
      if (verdict === 'drop') {
        discardQueuedSend(chatKey, msg.id)
        return
      }
      useMothershipQueueStore
        .getState()
        .deferRetry(chatKey, msg.id, sendRetry((msg.retry?.attempt ?? 0) + 1))
    },
    []
  )

  const runQueueDispatchLoop = useCallback(async () => {
    if (queueDispatchTaskRef.current) {
      return queueDispatchTaskRef.current
    }

    const task = (async () => {
      while (true) {
        const action = queueDispatchActionsRef.current.shift()
        if (!action) return

        if (action.epoch !== queueDispatchEpochRef.current) {
          continue
        }
        if (hasPendingChatAdmission()) continue

        const activeChatKey = chatKeyRef.current
        const queued = useMothershipQueueStore.getState().queues[activeChatKey] ?? []
        const headIndex = queued.findIndex(holdsPlace)
        /* A steer ahead of the head whose run ended goes first if that run never applied it. Its
           fate is read off the loop; every decision drains the queue again, so the head waits. */
        const steerAhead = queued
          .slice(0, headIndex === -1 ? undefined : headIndex)
          .some(
            (entry) =>
              entry.steeredInto &&
              !entry.steerApplied &&
              !queuedMessageDispatchIds.has(entry.id) &&
              !(sendingRef.current && streamIdRef.current === entry.steeredInto)
          )
        if (steerAhead) {
          void resolvePendingSteersRef.current(activeChatKey)
          continue
        }
        const queueState = useMothershipQueueStore.getState()
        const msg = queueState.queues[activeChatKey]?.find(holdsPlace)
        if (!msg || msg.hold) continue
        /** An automatic retry waits out its delay; the drain effect wakes it. */
        if (msg.retry && msg.retry.notBefore > Date.now()) continue
        // Pause draining if the head is bound to the composer; dispatching now
        // would race the eventual submit. The next kick on edit-resolve resumes us.
        if (queueState.editing[activeChatKey] === msg.id) continue
        const verdict = await checkResend(activeChatKey, msg)
        if (verdict !== 'send') {
          applyResendVerdict(activeChatKey, msg, verdict)
          continue
        }

        await dispatchQueuedMessage(msg, { epoch: action.epoch })
      }
    })()

    queueDispatchTaskRef.current = task

    return task.finally(() => {
      if (queueDispatchTaskRef.current === task) {
        queueDispatchTaskRef.current = null
      }
      if (queueDispatchActionsRef.current.length > 0) {
        void queueDispatchLoopRef.current()
      }
    })
  }, [dispatchQueuedMessage, hasPendingChatAdmission, checkResend, applyResendVerdict])
  queueDispatchLoopRef.current = runQueueDispatchLoop

  const enqueueQueueDispatch = useCallback((action: QueueDispatchActionInput) => {
    const epoch = queueDispatchEpochRef.current
    queueDispatchActionsRef.current.push({ ...action, epoch } as QueueDispatchAction)
    return queueDispatchLoopRef.current()
  }, [])
  enqueueQueueDispatchRef.current = enqueueQueueDispatch

  const removeFromQueue = useCallback((id: string) => {
    // If the message is mid-dispatch, mark it so the dispatch's failure-restore
    // path won't silently undo the user's removal.
    if (queuedMessageDispatchIds.has(id)) {
      userRemovedDuringDispatch.add(id)
    }
    discardQueuedSend(chatKeyRef.current, id)
  }, [])

  /** Drains the queue now, or once a Stop in progress settles; a live turn drains it when it ends. */
  const kickQueueDispatch = useCallback(function kick(): void {
    if (sendingRef.current) return
    const pendingStop = pendingStopPromiseRef.current
    if (pendingStop) {
      void pendingStop.then(kick, () => {})
      return
    }
    void enqueueQueueDispatchRef.current({ type: 'send_head' })
  }, [])

  /** Undecided resolutions of a steer since its run ended, before it goes out as a turn. */
  const steerResolutionAttemptsRef = useRef<Map<string, number> | null>(null)
  const steerResolutionAttempts = (steerResolutionAttemptsRef.current ??= new Map())
  /** The next resolution of a steer whose fate is still undecided. */
  const steerRetryTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>> | null>(null)
  const steerRetryTimers = (steerRetryTimersRef.current ??= new Map())
  useEffect(
    () => () => {
      for (const timer of steerRetryTimers.values()) clearTimeout(timer)
      steerRetryTimers.clear()
    },
    []
  )
  /** Resolutions in flight, so an overlapping trigger waits on the same read. */
  const steerResolutionsRef = useRef<Map<string, Promise<void>> | null>(null)
  const steerResolutions = (steerResolutionsRef.current ??= new Map())

  /**
   * Replaces a queue entry where it stands (`next` returning null removes it). False when it is no
   * longer queued, so a message the user removed meanwhile is never put back.
   */
  const replaceQueued = useCallback(
    (
      chatKey: string,
      id: string,
      next: (entry: QueuedMothershipMessage) => QueuedMothershipMessage | null
    ): boolean => {
      const store = useMothershipQueueStore.getState()
      const queueKey = liveQueueKey(chatKey)
      const queue = store.queues[queueKey] ?? EMPTY_MESSAGE_QUEUE
      const index = queue.findIndex((queued) => queued.id === id)
      if (index === -1) return false
      const replacement = next(queue[index])
      store.remove(queueKey, id)
      if (replacement) store.insertAt(queueKey, index, replacement)
      return true
    },
    []
  )

  const resolveSteer = useCallback(
    async (chatKey: string, entry: QueuedMothershipMessage) => {
      const { steeredInto, steeringId } = entry
      if (!steeredInto || !steeringId) return
      const settle = (next: QueuedMothershipMessage | null) => {
        steerResolutionAttempts.delete(entry.id)
        replaceQueued(chatKey, entry.id, () => next)
        kickQueueDispatch()
      }
      /** Still undecided: asked again after a backoff, and sent as a turn once the tries run out. */
      const retryLater = (whenExhausted: () => void) => {
        const attempts = (steerResolutionAttempts.get(entry.id) ?? 0) + 1
        steerResolutionAttempts.set(entry.id, attempts)
        if (attempts >= STEER_RESOLUTION_ATTEMPTS) {
          whenExhausted()
          return
        }
        const timer = setTimeout(
          () => {
            steerRetryTimers.delete(entry.id)
            void resolvePendingSteersRef.current(chatKey)
          },
          backoffWithJitter(attempts, null, { baseMs: 2000, maxMs: 15_000 })
        )
        steerRetryTimers.set(entry.id, timer)
      }
      const sendAsTurn = () => settle(steeredEntry(entry, steeringId))
      /* Its run stored its row, so it no longer holds the queue (`steerApplied`). Only its shown
         copy waits: it goes once a read of the transcript started now is in, so it never drops out
         of view before the row is there to take its place. A read that fails or hangs past
         TRANSCRIPT_READ_TIMEOUT_MS is tried again, and the copy goes when the tries run out. */
      const dropOnceRead = async () => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const read = await Promise.race([
          queryClient
            .fetchQuery({ ...mothershipChatHistoryQueryOptions(chatKey), staleTime: 0 })
            .then(
              () => true,
              () => false
            ),
          new Promise<false>((resolve) => {
            timer = setTimeout(() => resolve(false), TRANSCRIPT_READ_TIMEOUT_MS)
          }),
        ])
        clearTimeout(timer)
        if (read) settle(null)
        else retryLater(() => settle(null))
      }
      if (entry.steerApplied) {
        await dropOnceRead()
        return
      }
      const disposition = await readSteerDisposition(chatKey, steeredInto, steeringId)
      if (disposition === 'applied') {
        replaceQueued(chatKey, entry.id, (current) => ({ ...current, steerApplied: true }))
        kickQueueDispatch()
        await dropOnceRead()
      } else if (disposition === 'not_applied' || disposition === 'gone') sendAsTurn()
      else retryLater(sendAsTurn)
    },
    [replaceQueued, kickQueueDispatch, queryClient]
  )

  /**
   * Resolves the steers of `chatKey` still waiting on a run that is no longer live here, from the
   * disposition the worker keeps: `applied` is in the transcript (the stream that persists the run
   * wrote it), so the entry goes once a fresh read of the transcript is in; `not_applied` or a run
   * or chat that is gone goes out as a turn under its steeringId. A fate still undecided (unread,
   * `queued` or `unknown`) is asked again after a backoff, and after a few tries also goes out as a
   * turn, which turn admission refuses as `input_applied` if a run did apply it.
   */
  const resolvePendingSteers = useCallback(
    async (chatKey: string) => {
      const queue = useMothershipQueueStore.getState().queues[liveQueueKey(chatKey)] ?? []
      await Promise.all(
        queue.map((entry) => {
          if (!entry.steeredInto || queuedMessageDispatchIds.has(entry.id)) return undefined
          if (sendingRef.current && streamIdRef.current === entry.steeredInto) return undefined
          if (steerRetryTimers.has(entry.id)) return undefined
          const running = steerResolutions.get(entry.id)
          if (running) return running
          const resolution = resolveSteer(chatKey, entry).finally(() =>
            steerResolutions.delete(entry.id)
          )
          steerResolutions.set(entry.id, resolution)
          return resolution
        })
      )
    },
    [resolveSteer]
  )
  resolvePendingSteersRef.current = resolvePendingSteers

  /**
   * Send now for a message that can steer the live turn: it joins that turn instead of stopping
   * it. The entry is saved with its steeringId, held out of the drain and shown in the turn, before
   * the steer goes out, so a reload mid-request still knows the id. True when nothing more is to be
   * done now: the run holds it, its fate waits on the run ending, or the steered run is no longer
   * live and it drains behind whatever runs now. False sends it the old way, stopping the steered
   * run first: a message this turn cannot take (`shouldSteer`), or one the run refused, under its
   * steeringId.
   */
  const steerQueuedMessage = useCallback(
    async (chatKey: string, message: QueuedMothershipMessage): Promise<boolean> => {
      const streamId = streamIdRef.current
      const chatId = chatIdRef.current
      const turn = activeTurnRef.current
      const run: LiveRun | null =
        sendingRef.current &&
        streamId &&
        chatId === chatKey &&
        !pendingStopPromiseRef.current &&
        !hasPendingChatAdmission()
          ? {
              streamId,
              chatId,
              requestMode:
                (turn?.userMessageId === streamId
                  ? turn.optimisticAssistantMessage.requestMode
                  : undefined) ?? requestModeRef.current,
            }
          : null
      if (!run || !shouldSteer(message, run, streamingBlocksRef.current, Date.now())) return false

      const steeringId = generateId()
      if (
        !replaceQueued(chatKey, message.id, (entry) =>
          steeredEntry(entry, steeringId, run.streamId)
        )
      )
        return true
      queuedMessageDispatchIds.add(message.id)
      setDispatchingHeadId(message.id)
      try {
        let answer = await steerLiveRun(run, steeringId, message.content)
        /** A retry of the same input reads its disposition back, as the worker may have it. */
        if (answer.kind === 'unclear') answer = await steerLiveRun(run, steeringId, message.content)
        const runStillLive = sendingRef.current && streamIdRef.current === run.streamId
        if (answer.kind === 'in-run' && answer.settled) {
          replaceQueued(chatKey, message.id, (entry) => ({ ...entry, steerApplied: true }))
        }
        if (answer.kind !== 'refused') {
          /** The run may have ended while the steer was out, past the end that resolves it. */
          if (!runStillLive) {
            queuedMessageDispatchIds.delete(message.id)
            void resolvePendingSteers(chatKey)
          }
          return true
        }
        if (!replaceQueued(chatKey, message.id, (entry) => steeredEntry(entry, steeringId)))
          return true
        if (runStillLive) return false
        kickQueueDispatch()
        return true
      } finally {
        queuedMessageDispatchIds.delete(message.id)
        userRemovedDuringDispatch.delete(message.id)
        setDispatchingHeadId((current) => (current === message.id ? null : current))
      }
    },
    [hasPendingChatAdmission, replaceQueued, resolvePendingSteers, kickQueueDispatch]
  )

  /**
   * The run reported applying a steer (`steering_applied`): it is in that turn, so it never goes out
   * as a turn of its own. Its entry was saved before the steer went out, so marking it here settles
   * it whatever order this and the steer's answer arrive in; it stays shown until the chat's
   * transcript holds the row the server stores for it.
   */
  const confirmSteer = useCallback(
    (steeringId: string) => {
      const { queues } = useMothershipQueueStore.getState()
      for (const [queueKey, queue] of Object.entries(queues)) {
        const entry = queue.find((queued) => queued.steeringId === steeringId && queued.steeredInto)
        if (entry)
          replaceQueued(queueKey, entry.id, (current) => ({ ...current, steerApplied: true }))
      }
    },
    [replaceQueued]
  )
  confirmSteerRef.current = confirmSteer

  const sendQueuedMessageImmediately = useCallback(
    async (id?: string) => {
      const queueState = useMothershipQueueStore.getState()
      const chatKey = chatKeyRef.current
      const queue = queueState.queues[chatKey]
      /** With no id, the next message that would go out: a refused one waits for the user. */
      const msg =
        id === undefined ? queue?.find(holdsPlace) : queue?.find((queued) => queued.id === id)
      if (!msg || queueState.editing[chatKey] === msg.id) return
      if (queuedMessageDispatchIds.has(msg.id)) return
      if (chatPlanRequired) {
        useChatPlanModalStore.getState().open(workspaceId)
        return
      }
      /* Sent by hand, it still must not run a second turn: if the history shows it
         accepted, it is already in the chat. A history that cannot be read does not
         hold it back here; the user asked to send it, and the server deduplicates it
         while the earlier attempt's claim lasts. */
      if ((await checkResend(chatKey, msg)) === 'drop') {
        applyResendVerdict(chatKey, msg, 'drop')
        return
      }
      /* The read took time. Only what is still this view's queued, unedited and
         undispatched message may stop the running turn and go out. An entry that
         needed the read cannot be in the editor (editing refuses one possibly
         sent); the editing check covers an entry that skipped it. */
      const afterRead = useMothershipQueueStore.getState()
      const liveMessage = afterRead.queues[chatKey]?.find((queued) => queued.id === msg.id)
      if (
        chatKeyRef.current !== chatKey ||
        !surfaceMountedRef.current ||
        queuedMessageDispatchIds.has(msg.id) ||
        afterRead.editing[chatKey] === msg.id ||
        !liveMessage
      ) {
        return
      }
      if (liveMessage.hasUnavailableContexts) {
        toast.info(UNAVAILABLE_QUEUED_CONTEXT_ERROR)
        return
      }
      if (await steerQueuedMessage(chatKey, liveMessage)) return
      /* A steer that did not take may have waited on the network: only a message still queued
         in this view may stop the turn and go out. */
      if (
        chatKeyRef.current !== chatKey ||
        !surfaceMountedRef.current ||
        !useMothershipQueueStore.getState().queues[chatKey]?.some((queued) => queued.id === msg.id)
      ) {
        return
      }
      const admissionPending = hasPendingChatAdmission()

      // Explicit queue sends should supersede any older auto-drain work scheduled by finalize().
      queueDispatchActionsRef.current = queueDispatchActionsRef.current.filter(
        (queuedAction) => queuedAction.type !== 'send_head'
      )

      const queuedSendHandoff =
        msg.queuedSendHandoff ??
        ((sendingRef.current || pendingStopPromiseRef.current || admissionPending) && scopeKey
          ? (() => {
              const handoffChatId = selectedChatIdRef.current ?? chatIdRef.current
              const cachedActiveStreamId = handoffChatId
                ? queryClient.getQueryData<MothershipChatHistory>(
                    mothershipChatKeys.detail(handoffChatId)
                  )?.activeStreamId
                : undefined
              return {
                id: msg.id,
                ...(handoffChatId ? { chatId: handoffChatId } : {}),
                supersededStreamId:
                  streamIdRef.current ||
                  activeTurnRef.current?.userMessageId ||
                  (admissionPending ? pendingChatAdmissionRef.current?.userMessageId : undefined) ||
                  cachedActiveStreamId ||
                  null,
              }
            })()
          : undefined)

      const pendingStop =
        sendingRef.current || admissionPending
          ? stopGeneration({
              mode: 'queued-handoff',
            })
          : pendingStopPromiseRef.current

      await dispatchQueuedMessage(msg, {
        epoch: queueDispatchEpochRef.current,
        pendingStop,
        queuedSendHandoff,
        sentByUser: true,
      })
    },
    [
      chatPlanRequired,
      dispatchQueuedMessage,
      queryClient,
      stopGeneration,
      workspaceId,
      organizationId,
      scopeKey,
      hasPendingChatAdmission,
      checkResend,
      applyResendVerdict,
      toast,
      steerQueuedMessage,
    ]
  )

  const sendNow = useCallback(
    async (id?: string) => {
      await sendQueuedMessageImmediately(id)
    },
    [sendQueuedMessageImmediately]
  )

  const editQueuedMessage = useCallback(
    (id: string): QueuedMessage | undefined => {
      // Reject edits on a message already mid-dispatch; the slot is about to be
      // dropped. UI also disables this via `dispatchingHeadId`.
      if (queuedMessageDispatchIds.has(id)) return undefined
      const activeChatKey = chatKeyRef.current
      const queue = useMothershipQueueStore.getState().queues[activeChatKey] ?? EMPTY_MESSAGE_QUEUE
      const msg = queue.find((m) => m.id === id)
      if (!msg || msg.admissionUnknown) return undefined
      // Evict any sessionStorage handoff — a failed prior dispatch may have left
      // a pre-edit content snapshot that the recovery effect would otherwise replay.
      clearQueuedSendHandoffState(id)
      clearQueuedSendHandoffClaim(id)
      useMothershipQueueStore.getState().setEditing(activeChatKey, id)
      if (msg.hasUnavailableContexts) toast.info(UNAVAILABLE_CONTEXT_NOTICE)
      return msg
    },
    [toast]
  )

  const cancelQueueEdit = useCallback(() => {
    useMothershipQueueStore.getState().setEditing(chatKeyRef.current, null)
    // Resume dispatch if it paused on this slot.
    if (!sendingRef.current && !pendingStopPromiseRef.current) {
      void enqueueQueueDispatchRef.current({ type: 'send_head' })
    }
  }, [])

  /**
   * Sends held because the browser was offline are released once it is
   * online again: on the `online` event, and on mount in case it fired while
   * no chat surface was listening. The queue drain below sends a released head
   * under its usual rules (history loaded, no running turn). A chatless surface
   * first adopts what a dead mount of the same surface held, since that mount's
   * queue key died with it.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return
    const releaseHeldSends = () => useMothershipQueueStore.getState().releaseHeldUntilOnline()
    if (chatKey.startsWith(PENDING_CHAT_KEY_PREFIX)) {
      useMothershipQueueStore.getState().adoptHeldSends(chatKey, heldSendSurface)
    }
    if (navigator.onLine) releaseHeldSends()
    window.addEventListener('online', releaseHeldSends)
    return () => window.removeEventListener('online', releaseHeldSends)
  }, [chatKey, heldSendSurface])

  /** A recovered send already in history belongs to its accepted turn, even after Stop. */
  useEffect(() => {
    if (!chatHistory || chatHistory.id !== chatKeyRef.current) return
    const accepted = acceptedMessageIds(chatHistory)
    for (const queued of messageQueue) {
      if (queuedMessageDispatchIds.has(queued.id)) continue
      const requestId = queued.resumeUserMessageId
      if (!requestId || !accepted.has(requestId)) continue
      discardQueuedSend(chatHistory.id, queued.id)
    }
  }, [chatHistory, messageQueue])

  // Resume draining when a non-empty queue rehydrates with no active stream
  // (e.g. nav-back). Wait for chat history to confirm no `activeStreamId` to
  // avoid racing the reconnect path; mid-stream completions go through
  // `notifyTurnEnded`. Idempotent — the dispatch loop dedupes.
  const chatHistoryReady = chatHistory !== undefined
  const remoteActiveStreamId = chatHistory?.activeStreamId ?? null
  const queueHead = messageQueue.find(holdsPlace)
  const hasQueueHead = queueHead !== undefined
  const queueHeadHeld = queueHead?.hold !== undefined
  const queueHeadNotBefore = queueHead?.retry?.notBefore
  const [sendRetryWakeup, setSendRetryWakeup] = useState(0)
  /** A steer still waiting after a reload or a return to its chat is resolved once no run is live. */
  const hasPendingSteers = messageQueue.some((queued) => queued.steeredInto)
  useEffect(() => {
    if (!hasPendingSteers || sendingRef.current || (resolvedChatId && !chatHistoryReady)) return
    void resolvePendingSteersRef.current(chatKey)
  }, [hasPendingSteers, chatKey, resolvedChatId, chatHistoryReady, remoteActiveStreamId])
  useEffect(() => {
    if (!scopeKey) return
    if (!hasQueueHead || queueHeadHeld || chatPlanRequired) return
    if (queueHeadNotBefore !== undefined && queueHeadNotBefore > Date.now()) {
      const timer = setTimeout(
        () => setSendRetryWakeup((wakeups) => wakeups + 1),
        queueHeadNotBefore - Date.now()
      )
      return () => clearTimeout(timer)
    }
    if (sendingRef.current || pendingStopPromiseRef.current) return
    if (queueDispatchTaskRef.current) return
    if (resolvedChatId && !chatHistoryReady) return
    if (remoteActiveStreamId) return
    void enqueueQueueDispatchRef.current({ type: 'send_head' })
  }, [
    workspaceId,
    organizationId,
    scopeKey,
    messageQueue.length,
    hasQueueHead,
    queueHeadHeld,
    chatPlanRequired,
    queueHeadNotBefore,
    sendRetryWakeup,
    resolvedChatId,
    chatHistoryReady,
    remoteActiveStreamId,
  ])

  useEffect(() => {
    return () => {
      /* A chatless mount's queue key dies with it, so messages still queued there
         go to the next mount of this surface, as held sends do. A first message
         this unmount withdraws (its POST not yet answered, and not stopped) goes
         at their head: the follow-ups were written after it, and the next mount
         would otherwise send them before its handoff arrives. Alone, it keeps
         the usual cross-surface handoff. */
      const deadKey = chatKeyRef.current
      if (deadKey.startsWith(PENDING_CHAT_KEY_PREFIX)) {
        const queueStore = useMothershipQueueStore.getState()
        const withdrawing = pendingChatAdmissionRef.current
        if (
          withdrawing &&
          withdrawing.chatKey === deadKey &&
          abortControllerRef.current === withdrawing.controller &&
          (queueStore.queues[deadKey]?.length ?? 0) > 0
        ) {
          const { send } = withdrawing
          queueStore.insertAt(deadKey, 0, {
            id: generateId(),
            ...sendPayload(send),
            resumeUserMessageId: send.userMessageId,
            admissionUnknown: true,
          })
          withdrawnHeldAtUnmountRef.current ??= new Set()
          withdrawnHeldAtUnmountRef.current.add(send.userMessageId)
        }
        queueStore.holdForSurface(deadKey, heldSendSurfaceRef.current)
      }
      cancelActiveStreamRecovery()
      clearQueueDispatchState()
      streamGenRef.current++
      cancelActiveStreamReader()
      abortControllerRef.current?.abort('unmount:client_cleanup')
      abortControllerRef.current = null
      for (const controller of detachedChatResolutionControllers) {
        controller.abort('unmount:detached_chat_resolution')
      }
      detachedChatResolutionControllers.clear()
      persistedTurnWaitRef.current?.controller.abort('unmount:persisted_turn_wait')
      completedTurnRef.current = null
      clearActiveTurn()
      sendingRef.current = false
      // Release the editing slot — the composer it binds to is unmounting.
      useMothershipQueueStore.getState().setEditing(chatKeyRef.current, null)
    }
  }, [
    cancelActiveStreamRecovery,
    cancelActiveStreamReader,
    clearQueueDispatchState,
    clearActiveTurn,
  ])

  const retryChatHistory = useCallback(() => {
    void refetchChatHistory()
  }, [refetchChatHistory])

  /** A steer waiting on its run is in the transcript, not the queue the user sees. */
  const visibleQueue = useMemo(
    () =>
      messageQueue.some((queued) => queued.steeredInto)
        ? messageQueue.filter((queued) => !queued.steeredInto)
        : messageQueue,
    [messageQueue]
  )

  return {
    messages,
    isChatHistoryPending,
    retryChatHistory: isChatHistoryLoadError ? retryChatHistory : undefined,
    isChatUnavailable,
    isRetryingChatHistory: isChatHistoryLoadError && isChatHistoryFetching,
    isSending,
    error:
      error ??
      /* A failed first read with nothing on screen shows the Retry screen instead; a failed
         background refresh keeps the transcript that is already showing, so it says nothing. */
      (isChatHistoryLoadError && messages.length > 0 ? CHAT_HISTORY_LOAD_ERROR : null),
    resolvedChatId,
    desktopScopeId,
    sendMessage,
    stopGeneration: stopGenerationForUser,
    resources,
    activeResourceId: effectiveActiveResourceId,
    setActiveResourceId,
    setTableViewContext,
    addResource,
    removeResource,
    reorderResources,
    messageQueue: visibleQueue,
    removeFromQueue,
    sendNow,
    editQueuedMessage,
    cancelQueueEdit,
    editingQueuedId,
    dispatchingHeadId,
    previewSession,
    getCurrentRequestId,
  }
}
