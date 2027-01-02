import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { PersistedMessage } from '@/lib/mothership/chat/persisted-message'
import type { RevealedSimKeysByMessage } from '@/lib/mothership/chat/sim-key-redaction'
import { captureRevealedSimKeys } from '@/lib/mothership/chat/sim-key-redaction'
import type { SyntheticFilePreviewPayload } from '@/lib/mothership/request/session'
import type { FilePreviewSession } from '@/lib/mothership/request/session/file-preview-session-contract'
import type {
  ChatResourceAddress,
  MothershipResourceUpdate,
} from '@/lib/mothership/resources/types'
import {
  createTurnModel,
  type TurnModel,
} from '@/app/workspace/[workspaceId]/home/hooks/stream/turn-model'
import {
  contentBlocksToModel,
  modelMainText,
  modelToContentBlocks,
} from '@/app/workspace/[workspaceId]/home/hooks/stream/turn-model-serialize'
import type { ResourceEventHandler } from '@/app/workspace/[workspaceId]/home/hooks/use-chat'
import type {
  ChatError,
  ChatMessage,
  ChatRequestMode,
  ContentBlock,
  MothershipResource,
} from '@/app/workspace/[workspaceId]/home/types'
import {
  type MothershipChatHistory,
  refreshMothershipChatDetail,
} from '@/hooks/queries/mothership-chats'

/** Minimum spacing between text-driven snapshot flushes (see flushText). */
const MIN_TEXT_FLUSH_INTERVAL_MS = 50

export type ActiveTurn = {
  userMessageId: string
  assistantMessageId: string
  optimisticUserMessage: ChatMessage
  optimisticAssistantMessage: ChatMessage
}

interface StreamLoopOptions {
  preserveExistingState?: boolean
  /**
   * The real wire cursor the preserved snapshot corresponds to. The
   * preserve-state rebuild assigns synthetic seqs (1..M, M = synthesized
   * envelope count) — a unit unrelated to wire seq — while the reducer's
   * `seq <= lastSeq` idempotency guard compares against incoming REAL seqs.
   * Re-baselining lastSeq to this cursor keeps the guard in wire units so a
   * turn with many tool/subagent blocks but few wire events can never have
   * M >= afterCursor+1 silently drop the first resumed events.
   */
  resumeCursor?: string
  /**
   * Batch-replay mode: suppress every intermediate snapshot write and publish
   * ONE atomic flush when the stream ends (processSSEStream calls forceFlush).
   * A reconnect replay re-derives content the user already saw — rendering it
   * incrementally collapses the visible message to a prefix and re-arms the
   * smooth-reveal/fade over text that was already on screen. With one terminal
   * flush the rendered content only ever appends.
   */
  deferFlushes?: boolean
  suppressedWorkflowToolStartIds?: ReadonlySet<string>
  /**
   * The desktop app's background executor runs this turn's desktop tools, as Sim says when it
   * serves the stream. The view then only shows those calls: it never starts or reports them.
   */
  desktopToolsOnDevice?: boolean
  targetChatId?: string
  shouldContinue?: () => boolean
}

interface StreamLoopState {
  /**
   * The normalized turn model — the single source of truth for streamed state.
   * `reduceEvent` folds every event into it; `flush` serializes it to the
   * persisted/rendered `contentBlocks` shape. The handlers carry no block state.
   */
  model: TurnModel
  streamRequestId: string | undefined
  /** Search tab opened during this turn, even before React commits it to resourcesRef. */
  liveSearchResource: Pick<MothershipResource, 'type' | 'id' | 'workspaceId'> | undefined
  sawStreamError: boolean
  sawCompleteEvent: boolean
  /** The terminal complete frame's status — the SERVER's verdict on the turn. */
  completionStatus: 'complete' | 'error' | 'cancelled' | null
  /**
   * Turn admission refused this turn because its id names a steer a run already applied: the
   * message is in that run's turn, so the refusal is no failure.
   */
  inputApplied: boolean
  browserAgentRunIds: Set<string>
  scheduledTextFlushFrame: number | null
  /** Trailing timer for the min-interval text-flush gate (see flushText). */
  scheduledTextFlushTimer: ReturnType<typeof setTimeout> | null
  /** Chats a batch replay recovered resources for, reloaded once by its terminal flush. */
  deferredChatDetailRefreshes: Set<string>
}

export interface StreamEventScope {
  scopedParentToolCallId: string | undefined
  scopedAgentId: string | undefined
  scopedSpanId: string | undefined
}

export interface StreamLoopDeps {
  requestMode: ChatRequestMode
  viewerId?: string
  citedSourcesEnabled?: boolean
  workspaceId?: string
  organizationId?: string
  queryClient: QueryClient
  refreshRoute?: () => void
  assistantId: string
  expectedGen: number | undefined
  options: StreamLoopOptions

  setError: Dispatch<SetStateAction<ChatError | null>>
  setPendingMessages: Dispatch<SetStateAction<ChatMessage[]>>
  setResolvedChatId: Dispatch<SetStateAction<string | undefined>>
  /** Adopts a server-created chat before any event handler mutates chatIdRef. */
  adoptResolvedChatId: (chatId: string, options?: { replaceHomeHistory?: boolean }) => void
  setResources: Dispatch<SetStateAction<MothershipResource[]>>
  setActiveResourceId: Dispatch<SetStateAction<string | null>>

  addResource: (resource: MothershipResourceUpdate) => boolean
  removeResource: (resource: ChatResourceAddress) => void
  /** Drops a queued client write that would re-add a resource the server already removed. */
  discardPendingResourceUpsert: (resource: ChatResourceAddress) => void
  startClientWorkflowTool: (id: string, name: string, args: Record<string, unknown>) => void
  startClientLocalFilesystemTool: (id: string, name: string, args: Record<string, unknown>) => void
  startClientComputerTool: (id: string, args: Record<string, unknown>, ts?: string) => void
  startClientBrowserTool: (
    id: string,
    name: string,
    args: Record<string, unknown>,
    ts?: string
  ) => void
  startClientTerminalTool: (
    id: string,
    name: string,
    args: Record<string, unknown>,
    ts?: string
  ) => void
  /** The run applied a Send-now steer (`run`/`steering_applied`). */
  onSteeringApplied: (steeringId: string) => void
  startBrowserAgentRun: (runId: string) => void
  endBrowserAgentRun: (runId: string) => void
  clearBrowserAgentRuns: () => void
  upsertMothershipChatHistory: (
    chatId: string,
    updater: (current: MothershipChatHistory) => MothershipChatHistory
  ) => void
  ensureWorkflowInRegistry: (resourceId: string, title: string, workspaceId: string) => boolean

  onPreviewPhase: (payload: SyntheticFilePreviewPayload, streamId: string | undefined) => void
  applyPreviewSessionUpdate: (
    session: FilePreviewSession,
    options?: { activate?: boolean }
  ) => unknown
  removePreviewSessionImmediate: (sessionId: string) => unknown
  promoteFileResource: (fileId: string, title: string) => void
  shouldAutoActivatePreviewSession: (session: FilePreviewSession) => boolean

  buildAssistantSnapshotMessage: (params: {
    id: string
    streamId?: string
    content: string
    contentBlocks: ContentBlock[]
    requestId?: string
  }) => PersistedMessage
  hasTerminalPersistedAssistantForStream: (
    messages: PersistedMessage[],
    streamId: string,
    liveAssistantId: string
  ) => boolean
  reconcileLiveAssistantTurn: (params: {
    messages: PersistedMessage[]
    streamId: string
    liveAssistant: PersistedMessage
    activeStreamId: string | null
  }) => PersistedMessage[]

  streamGenRef: MutableRefObject<number>
  streamingBlocksRef: MutableRefObject<ContentBlock[]>
  streamingContentRef: MutableRefObject<string>
  chatIdRef: MutableRefObject<string | undefined>
  selectedChatIdRef: MutableRefObject<string | undefined>
  streamIdRef: MutableRefObject<string | undefined>
  revealedSimKeys: RevealedSimKeysByMessage
  pendingUserMsgRef: MutableRefObject<PersistedMessage | null>
  activeTurnRef: MutableRefObject<ActiveTurn | null>
  resourcesRef: MutableRefObject<MothershipResource[]>
  activeResourceIdRef: MutableRefObject<string | null>
  onTitleUpdateRef: MutableRefObject<(() => void) | undefined>
  onResourceEventRef: MutableRefObject<ResourceEventHandler | undefined>
  previewSessionRef: MutableRefObject<FilePreviewSession | null>
  previewSessionsRef: MutableRefObject<Record<string, FilePreviewSession>>
  latestPreviewTargetToolCallIdRef: MutableRefObject<string | null>
  activePreviewSessionIdRef: MutableRefObject<string | null>
  completedPreviewResourceHandoffRef: MutableRefObject<Map<
    string,
    { sessionId: string; suppressActivation: boolean }
  > | null>
  previewActivationOwnerRef: MutableRefObject<Map<string, string | null> | null>
}

interface StreamLoopOps {
  isStale: () => boolean
  flush: () => void
  flushText: () => void
  /**
   * Real flush that bypasses `deferFlushes` — the batch-replay terminal flush — then
   * reloads each chat the replay recovered resources for.
   */
  forceFlush: () => void
}

export interface StreamLoopContext {
  state: StreamLoopState
  ops: StreamLoopOps
  deps: StreamLoopDeps
}

/**
 * Builds the per-stream context for `processSSEStream`: the mutable accumulation
 * state, the bound operations the event handlers share (block builders, `flush`,
 * staleness), and the injected hook dependencies. A fresh context is created per
 * stream invocation so overlapping/superseded streams never cross-write state;
 * `isStale` carries the exact generation + `shouldContinue` guard, and the
 * `preserveExistingState` reconnect path rehydrates blocks, the tool index, and
 * the subagent indexes from the supplied refs.
 */
export function createStreamLoopContext(deps: StreamLoopDeps): StreamLoopContext {
  const preserveState = deps.options.preserveExistingState === true

  const state: StreamLoopState = {
    // On a reconnect that preserves state, rebuild the model from the last
    // serialized snapshot so live events fold into the identical model.
    model: preserveState
      ? contentBlocksToModel(deps.streamingBlocksRef.current)
      : createTurnModel(),
    streamRequestId: undefined,
    liveSearchResource: undefined,
    sawStreamError: false,
    sawCompleteEvent: false,
    completionStatus: null,
    inputApplied: false,
    browserAgentRunIds: new Set(),
    scheduledTextFlushFrame: null,
    scheduledTextFlushTimer: null,
    deferredChatDetailRefreshes: new Set(),
  }

  if (preserveState) {
    // Convert the rebuilt model's synthetic lastSeq back into wire units (see
    // StreamLoopOptions.resumeCursor). Without this, incoming real seqs are
    // compared against a synthetic envelope count.
    const resumeCursor = Number(deps.options.resumeCursor)
    if (Number.isFinite(resumeCursor) && resumeCursor >= 0) {
      state.model.lastSeq = resumeCursor
    }
  }

  const isStale = () =>
    (deps.expectedGen !== undefined && deps.streamGenRef.current !== deps.expectedGen) ||
    deps.options.shouldContinue?.() === false

  // Deferred (batch-replay) runs keep the previous refs intact until the
  // terminal flush: they are what a mid-replay stop persists, and clearing
  // them buys nothing when no intermediate flush will read them.
  if (!preserveState && !isStale() && deps.options.deferFlushes !== true) {
    deps.streamingContentRef.current = ''
    deps.streamingBlocksRef.current = []
  }

  const flush = () => {
    if (isStale()) return
    // The model is authoritative: serialize it to the persisted/rendered block
    // shape and main-lane content for every snapshot write.
    const modelBlocks = modelToContentBlocks(state.model, {
      workspaceId: deps.workspaceId,
      resources: deps.resourcesRef.current,
    })
    const modelContent = modelMainText(state.model)
    deps.streamingBlocksRef.current = modelBlocks
    deps.streamingContentRef.current = modelContent
    captureRevealedSimKeys(
      deps.revealedSimKeys,
      [deps.assistantId, state.streamRequestId],
      modelContent,
      modelBlocks
    )
    const activeChatId = deps.options.targetChatId ?? deps.chatIdRef.current
    if (!activeChatId) {
      const snapshot: Partial<ChatMessage> = {
        content: modelContent,
        contentBlocks: modelBlocks,
        ...(deps.streamIdRef.current ? { streamId: deps.streamIdRef.current } : {}),
      }
      if (state.streamRequestId) snapshot.requestId = state.streamRequestId
      deps.setPendingMessages((prev) => {
        if (deps.expectedGen !== undefined && deps.streamGenRef.current !== deps.expectedGen) {
          return prev
        }
        const idx = prev.findIndex((m) => m.id === deps.assistantId)
        if (idx >= 0) {
          return prev.map((m) => (m.id === deps.assistantId ? { ...m, ...snapshot } : m))
        }
        return [
          ...prev,
          { id: deps.assistantId, role: 'assistant' as const, content: '', ...snapshot },
        ]
      })
      return
    }

    const assistantMessage = deps.buildAssistantSnapshotMessage({
      id: deps.assistantId,
      ...(deps.streamIdRef.current ? { streamId: deps.streamIdRef.current } : {}),
      content: modelContent,
      contentBlocks: modelBlocks,
      ...(state.streamRequestId ? { requestId: state.streamRequestId } : {}),
    })
    deps.upsertMothershipChatHistory(activeChatId, (current) => {
      const streamId = deps.streamIdRef.current ?? current.activeStreamId ?? deps.assistantId
      const terminalPersistedAssistantExists =
        current.activeStreamId !== streamId &&
        deps.hasTerminalPersistedAssistantForStream(current.messages, streamId, assistantMessage.id)
      const reconciledMessages = deps.reconcileLiveAssistantTurn({
        messages: current.messages,
        streamId,
        liveAssistant: assistantMessage,
        activeStreamId: current.activeStreamId,
      })
      const skippedTerminalLiveWrite = reconciledMessages === current.messages
      return {
        ...current,
        messages: reconciledMessages,
        activeStreamId:
          skippedTerminalLiveWrite || terminalPersistedAssistantExists
            ? current.activeStreamId
            : (deps.streamIdRef.current ?? current.activeStreamId),
      }
    })
  }

  // Text flushes are the hot path (one per streamed chunk); every flush
  // re-serializes the whole model and re-runs the transcript-wide memos
  // downstream. The min-interval gate caps that at ~20 snapshots/sec — the
  // visible pacing is owned by the smooth-text reveal, so a 50ms snapshot
  // cadence is indistinguishable from per-frame. Tool/lifecycle flushes stay
  // immediate, and they push the next text flush out via lastFlushAtMs.
  let lastFlushAtMs = 0
  const flushAndStamp = () => {
    lastFlushAtMs = Date.now()
    flush()
  }

  const flushText = () => {
    if (deps.options.deferFlushes === true) return
    if (isStale()) return
    if (state.scheduledTextFlushFrame !== null || state.scheduledTextFlushTimer !== null) return
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      flushAndStamp()
      return
    }
    const scheduleFrame = () => {
      state.scheduledTextFlushFrame = window.requestAnimationFrame(() => {
        state.scheduledTextFlushFrame = null
        flushAndStamp()
      })
    }
    const waitMs = MIN_TEXT_FLUSH_INTERVAL_MS - (Date.now() - lastFlushAtMs)
    if (waitMs <= 0) {
      scheduleFrame()
      return
    }
    state.scheduledTextFlushTimer = setTimeout(() => {
      state.scheduledTextFlushTimer = null
      scheduleFrame()
    }, waitMs)
  }

  const ops: StreamLoopOps = {
    isStale,
    flush: () => {
      if (deps.options.deferFlushes === true) return
      flushAndStamp()
    },
    flushText,
    forceFlush: () => {
      flush()
      for (const chatId of state.deferredChatDetailRefreshes) {
        refreshMothershipChatDetail(deps.queryClient, chatId)
      }
      state.deferredChatDetailRefreshes.clear()
    },
  }

  return { state, ops, deps }
}
