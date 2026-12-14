'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { escapeRegExp } from '@sim/utils/string'
import { useQueries } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { isApiClientError } from '@/lib/api/client/errors'
import { useSession } from '@/lib/auth/client'
import { MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import { desktopChatScopeId } from '@/lib/desktop/chat-scope'
import { knowledgeDocumentLink } from '@/lib/knowledge/search/source-url'
import type { ChatMessage, ChatRequestMode } from '@/lib/mothership/chat/types'
import type { MothershipResource } from '@/lib/mothership/resources/types'
import { finishTerminalHandoff, isTerminalAvailable } from '@/lib/terminal/transport'
import { toast } from '@/lib/toast/sink'
import { draftToSend } from '@/app/(product)/_lib/data/chat-draft'
import { isRunningWait, toPlatformTurns } from '@/app/(product)/_lib/data/chat-model'
import { useAssistantReview } from '@/app/(product)/_lib/data/chat-review'
import type {
  ChatRuntime,
  ChatSource,
  PlatformPart,
  PlatformTurn,
  ToolDecision,
} from '@/app/(product)/_lib/data/models/chat'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { useWorkspaceCapabilities } from '@/app/(product)/_lib/data/workspace-capabilities'
import { plural } from '@/app/(product)/_lib/shared/plural'
import { getMothershipUseChatOptions, useChat } from '@/hooks/mothership-chat/use-chat'
import {
  useChatResourcePanel,
  useResourcePanelController,
} from '@/hooks/mothership-chat/use-resource-panel'
import { useSubmitCopilotFeedback } from '@/hooks/queries/copilot-feedback'
import { useDecideToolPermissions } from '@/hooks/queries/copilot-tool-permissions'
import {
  documentQueryOptions,
  KNOWLEDGE_DOCUMENT_DETAIL_STALE_TIME,
} from '@/hooks/queries/kb/knowledge'
import {
  useForkMothershipChat,
  useMarkMothershipChatRead,
  useMothershipChatHistory,
} from '@/hooks/queries/mothership-chats'
import { useToolPermissionStore } from '@/stores/tool-permission/store'

/** A running `wait` counts down, and nothing else re-renders during the pause. */
function useWaitClock(messages: readonly ChatMessage[], streaming: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  const waiting = streaming && isRunningWait(messages)
  useEffect(() => {
    if (!waiting) return
    const interval = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(interval)
  }, [waiting])
  return waiting ? now : 0
}

/** History timestamps, then the first instant a live message appeared. */
function useMessageClock(chatId: string | undefined) {
  const history = useMothershipChatHistory(chatId)
  const seen = useRef<Map<string, number> | null>(null)
  const persisted = useMemo(() => {
    const map = new Map<string, number>()
    for (const message of history.data?.messages ?? []) {
      const at = message.timestamp ? Date.parse(message.timestamp) : Number.NaN
      map.set(message.id, Number.isNaN(at) ? 0 : at)
    }
    return map
  }, [history.data?.messages])
  const sentAt = useCallback(
    (message: ChatMessage): number | undefined => {
      const stored = persisted.get(message.id)
      if (stored) return stored
      seen.current ??= new Map()
      const first = seen.current.get(message.id)
      if (first) return first
      const at = Date.now()
      seen.current.set(message.id, at)
      return at
    },
    [persisted]
  )
  const isPersisted = useCallback((id: string) => persisted.has(id), [persisted])
  return {
    sentAt,
    isPersisted,
    title: history.data?.title,
    loadFailed: history.isError,
  }
}

/** A cited link that no longer opens: its document is gone, or the reader can no longer read it. */
function isGone(error: unknown): boolean {
  return isApiClientError(error) && (error.status === 403 || error.status === 404)
}

/** Prose cites each source as a Markdown link; a gone one keeps its label as plain text. */
function unlinkProse(parts: readonly PlatformPart[], gone: ReadonlySet<string>): PlatformPart[] {
  const links = [...gone].map((url) => new RegExp(`\\[([^\\]]*)\\]\\(${escapeRegExp(url)}\\)`, 'g'))
  return parts.map((part) =>
    part.kind === 'prose' && part.segments
      ? {
          ...part,
          segments: part.segments.map((segment) =>
            segment.kind === 'markdown'
              ? {
                  ...segment,
                  text: links.reduce((text, link) => text.replace(link, '$1'), segment.text),
                }
              : segment
          ),
        }
      : part
  )
}

/**
 * The transcript with every cited Sim knowledge document that no longer opens marked unavailable,
 * in its Sources list and in the prose that cites it. A saved answer keeps its citations when the
 * documents go (a personal Search index removed when its owner joined a team), so each Sim document
 * link is read first; one the reader cannot open renders without a link. A read that fails for any
 * other reason leaves the link as it is.
 */
function useAvailableSources(turns: readonly PlatformTurn[]): readonly PlatformTurn[] {
  const documents = useMemo(() => {
    const byUrl = new Map<string, { knowledgeBaseId: string; documentId: string }>()
    for (const turn of turns) {
      if (turn.role !== 'assistant') continue
      for (const source of turn.sources ?? []) {
        if (!source.url || byUrl.has(source.url)) continue
        const document = knowledgeDocumentLink(source.url)
        if (document) byUrl.set(source.url, document)
      }
    }
    return [...byUrl]
  }, [turns])
  const gone = useQueries({
    queries: documents.map(([, document]) => ({
      ...documentQueryOptions(document.knowledgeBaseId, document.documentId),
      staleTime: KNOWLEDGE_DOCUMENT_DETAIL_STALE_TIME,
      retry: false,
    })),
    combine: (results) =>
      documents.flatMap(([url], index) => (isGone(results[index]?.error) ? [url] : [])).join('\n'),
  })
  return useMemo(() => {
    if (!gone) return turns
    const urls = new Set(gone.split('\n'))
    return turns.map((turn) =>
      turn.role === 'assistant' &&
      turn.sources?.some((source) => source.url !== undefined && urls.has(source.url))
        ? {
            ...turn,
            parts: unlinkProse(turn.parts, urls),
            sources: turn.sources.map(
              (source): ChatSource =>
                source.url !== undefined && urls.has(source.url)
                  ? { ...source, unavailable: true }
                  : source
            ),
          }
        : turn
    )
  }, [turns, gone])
}

/**
 * A chat a route opened, as its server gate read it (`readOpenChat`): its id and, for a workspace
 * chat, the workspace it lives in. Only the gate builds one, so a chat's id never reaches the hook
 * without the scope its sends and Stops must name.
 */
export interface OpenedChat {
  id: string
  workspaceId?: string
}

interface LiveChatOptions {
  /** The chat to open; absent for a new one, which belongs to the organization. */
  opened?: OpenedChat
  requestMode: ChatRequestMode
  /**
   * The page a chat is embedded in beside its own subject, such as a meeting's Ask tab: a finished
   * turn's notification returns there, and with no panel beside it the chat projects no desktop
   * tabs, keeps no resource in that page's address and opens no resources. Its replies can only be
   * copied: no rating or fork carries their text out of the chat, since they quote the subject.
   */
  embeddedAt?: string
}

/**
 * Drives the existing chat hook for a Platform surface. Every send, steer, stream, stop and
 * reconnect rule stays in `useChat`; this module only supplies this app's URLs and projects its state.
 */
export function useLiveChatRuntime({ opened, requestMode, embeddedAt }: LiveChatOptions) {
  const surface = useOrganization()
  const { organization } = surface
  const pathFor = (id: string) => surfaceHref(surface, `/chat/${id}`)
  const organizationId = organization.id
  const router = useRouter()
  const controller = useResourcePanelController()
  const { data: session } = useSession()
  const chatId = opened?.id
  const chat = useChat({ organizationId, workspaceId: opened?.workspaceId }, chatId, {
    ...getMothershipUseChatOptions({
      requestMode,
      isNewChatRoute: (pathname) => pathname === surfaceHref(surface, '/chat'),
      // A chat's address keeps only its open resource; its route reads the chat's mode itself.
      getChatUrl: (id) => {
        const resource = controller.activeResourceState[0]
        return `${pathFor(id)}${resource ? `?resource=${encodeURIComponent(resource)}` : ''}`
      },
      ...(embeddedAt
        ? { notificationRoute: () => embeddedAt }
        : {
            onResourceEvent: controller.onResourceEvent,
            activeResourceState: controller.activeResourceState,
          }),
    }),
    ...(embeddedAt ? { projectsDesktopTabs: false } : {}),
  })
  const panel = useChatResourcePanel(chat, controller, session?.user?.id)
  const streaming = chat.isSending || chat.isReconnecting
  const clock = useMessageClock(chat.resolvedChatId)
  const now = useWaitClock(chat.messages, streaming)
  const { sentAt, isPersisted } = clock
  const workspaceId = opened?.workspaceId
  const turns = useAvailableSources(
    useMemo(
      () => toPlatformTurns(chat.messages, { streaming, sentAt, now, isPersisted, workspaceId }),
      [chat.messages, streaming, sentAt, now, isPersisted, workspaceId]
    )
  )

  const { sendMessage, stopGeneration } = chat
  const assistantOptions = useMemo(
    () => ({
      requestMode,
      ...(requestMode === 'assistant' ? { assistantSearchLevel: 'fast' as const } : {}),
    }),
    [requestMode]
  )

  const { mutate: markRead } = useMarkMothershipChatRead({ organizationId })
  useEffect(() => {
    if (chat.resolvedChatId && !streaming) markRead(chat.resolvedChatId)
  }, [chat.resolvedChatId, streaming, markRead])

  useEffect(() => {
    if (chat.error) toast.error(chat.error)
  }, [chat.error])

  // Taken once the mount settles: a send started in a mount torn down at once (StrictMode's replay,
  // a remount) is withdrawn and handed back to storage after the next mount has already looked.
  useEffect(() => {
    if (chatId) return
    const timer = setTimeout(() => {
      const handoff = MothershipHandoffStorage.consume({ organizationId }, undefined, requestMode)
      if (handoff && (handoff.message || handoff.fileAttachments?.length)) {
        void sendMessage(handoff.message ?? '', handoff.fileAttachments, handoff.contexts, {
          ...assistantOptions,
          ...(handoff.resumeUserMessageId
            ? { resumeUserMessageId: handoff.resumeUserMessageId }
            : {}),
          ...(handoff.assistantSearch ? { assistantSearch: handoff.assistantSearch } : {}),
        })
      }
    })
    return () => clearTimeout(timer)
  }, [chatId, organizationId, requestMode, sendMessage, assistantOptions])

  const register = useToolPermissionStore((state) => state.register)
  const unregister = useToolPermissionStore((state) => state.unregister)
  const registerApproval = useCallback(
    (toolCallId: string) => {
      register(toolCallId)
      return () => unregister(toolCallId)
    },
    [register, unregister]
  )
  const markSubmitted = useToolPermissionStore((state) => state.markSubmitted)
  const clearSubmitted = useToolPermissionStore((state) => state.clearSubmitted)
  const awaitingIds = useToolPermissionStore((state) => state.awaitingIds)
  const submittedIds = useToolPermissionStore((state) => state.submittedIds)
  const { mutateAsync: decideToolPermissions } = useDecideToolPermissions()
  // A workspace's permission group can withhold remembering a tool; the server then asks again.
  const rememberable = useWorkspaceCapabilities(opened?.workspaceId).isCapabilityAllowed(
    'copilot.tool_auto_approval'
  )
  const approvals = useMemo(
    () => ({
      outstanding: awaitingIds.filter((id) => !submittedIds.includes(id)),
      submitted: submittedIds,
      rememberable,
    }),
    [awaitingIds, submittedIds, rememberable]
  )
  const decideTools = useCallback(
    async (ids: readonly string[], decision: ToolDecision): Promise<'ok' | 'gone'> => {
      const list = [...ids]
      markSubmitted(list)
      try {
        await decideToolPermissions({ ids: list, decision })
        return 'ok'
      } catch (error) {
        if (isApiClientError(error) && error.status === 404) return 'gone'
        clearSubmitted(list)
        throw error
      }
    },
    [clearSubmitted, decideToolPermissions, markSubmitted]
  )

  const submitFeedback = useSubmitCopilotFeedback()
  const forkChat = useForkMothershipChat({ organizationId })
  const review = useAssistantReview({
    organizationId,
    chatId: chat.resolvedChatId,
    messages: chat.messages,
    active: chat.isSending,
    enabled: requestMode === 'assistant',
  })

  const openResource: ChatRuntime['openResource'] = ({ type, id, title, ...resource }) => {
    const workspaceId = resource.workspaceId ?? opened?.workspaceId
    if (!workspaceId) {
      toast.error('This resource is unavailable.')
      return
    }
    panel.addResourceFromUser({
      type: type as MothershipResource['type'],
      id,
      title,
      workspaceId,
    })
    panel.expandResource()
  }

  /** What only a chat on its own page offers; an embedded chat drops all of it (`embeddedAt`). */
  const standalone: Pick<ChatRuntime, 'openResource' | 'viewSources' | 'rate' | 'fork'> =
    embeddedAt
      ? {}
      : {
          openResource,
          viewSources: (turnId, requestId) =>
            panel.addResourceFromUser({
              type: 'sources',
              id: 'cited-sources',
              title: 'Sources',
              sources: { messageId: turnId, ...(requestId ? { requestId } : {}) },
            }),
          rate: async ({ query, response, positive, details }) => {
            if (!chat.resolvedChatId) return
            await submitFeedback.mutateAsync({
              chatId: chat.resolvedChatId,
              userQuery: query,
              agentResponse: response,
              isPositiveFeedback: positive,
              feedback: details,
            })
          },
          fork: async (turnId) => {
            if (!chat.resolvedChatId) return
            const result = await forkChat.mutateAsync({
              chatId: chat.resolvedChatId,
              upToMessageId: turnId,
            })
            if (result.failedFileCopies) {
              toast.warning(
                `${plural(result.failedFileCopies, 'file')} could not be copied to the fork`
              )
            }
            router.push(pathFor(result.id))
          },
        }

  const runtime: ChatRuntime = {
    chatId: chat.resolvedChatId,
    title: clock.title ?? 'New chat',
    status:
      chat.isChatHistoryPending && chatId && !chat.messages.length
        ? 'loading'
        : chat.isReconnecting
          ? 'reconnecting'
          : chat.isSending
            ? 'sending'
            : 'idle',
    loadFailed: clock.loadFailed && !chat.messages.length,
    turns,
    send: (draft) => {
      if (draft.attachments.some((attachment) => attachment.uploading)) return false
      const { files, contexts } = draftToSend(draft)
      if (!draft.text && !files.length) return false
      if (requestMode !== 'assistant') panel.prepareResourceViewForAgentTurn()
      void sendMessage(
        draft.text,
        files.length ? files : undefined,
        contexts.length ? contexts : undefined,
        assistantOptions
      )
      return undefined
    },
    sendText: (text) => {
      void sendMessage(text, undefined, undefined, assistantOptions)
    },
    stop: () => {
      void stopGeneration()
    },
    retryMessage: chat.retryMessage,
    dismissMessage: chat.dismissMessage,
    approvals,
    registerApproval,
    decideTools,
    review,
    ...standalone,
    finishTerminalHandoff: isTerminalAvailable()
      ? (terminalId) => {
          void finishTerminalHandoff(terminalId, desktopChatScopeId('', chat.resolvedChatId))
        }
      : undefined,
  }
  return { runtime, chat, panel, controller }
}
