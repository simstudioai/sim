'use client'

import { Suspense, use, useCallback, useEffect, useRef, useState } from 'react'
import { cn, toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { useQueryClient } from '@tanstack/react-query'
import dynamic from 'next/dynamic'
import { useParams, useRouter } from 'next/navigation'
import { PermissionAccessBoundary } from '@/components/access-requests/permission-access-boundary'
import { LoadingStatus } from '@/components/ui/loading-status'
import { LandingPromptStorage, MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import {
  addMothershipContexts,
  MOTHERSHIP_SEND_MESSAGE_EVENT,
  type MothershipSendMessageDetail,
} from '@/lib/mothership/events'
import type { OrganizationSurfaceContext } from '@/lib/organizations/surface'
import { captureEvent } from '@/lib/posthog/client'
import { OrganizationLanding } from '@/app/o/[organizationId]/components/organization-landing'
import { ChatHeader } from '@/app/workspace/[workspaceId]/home/components/chat-header'
import { ChatPlanNotice } from '@/app/workspace/[workspaceId]/home/components/chat-plan-notice'
import { ChatResourcePanel } from '@/app/workspace/[workspaceId]/home/components/chat-resource-panel'
import { RESOURCE_HEADER_CLASSES } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tab-controls'
import { HomeFallback } from '@/app/workspace/[workspaceId]/home/home-fallback'
import { sendPayload } from '@/app/workspace/[workspaceId]/home/hooks/send-queue-policy'
import { useChatErrorToast } from '@/app/workspace/[workspaceId]/home/hooks/use-chat-error-toast'
import {
  useChatResourcePanel,
  useResourcePanelController,
} from '@/app/workspace/[workspaceId]/home/hooks/use-resource-panel'
import { useRestoredChatEntry } from '@/app/workspace/[workspaceId]/home/hooks/use-restored-chat-entry'
import {
  fetchWorkspaceResourceRef,
  readCachedWorkspaceResourceRef,
} from '@/app/workspace/[workspaceId]/home/resolve-resource-ref'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { useMarkMothershipChatRead } from '@/hooks/queries/mothership-chats'
import { useOAuthReturnRouter } from '@/hooks/use-oauth-return'
import { usePostHog } from '@/hooks/use-posthog'
import type { ChatContext } from '@/stores/panel'
import { ChatSurfaceProvider, CreditsChip, UserInput } from './components'
import { getMothershipUseChatOptions, useChat } from './hooks'
import type {
  FileAttachmentForApi,
  MothershipResource,
  MothershipResourceType,
  WorkspaceResourceRef,
} from './types'

const logger = createLogger('Home')

/**
 * The conversation view renders every message's markdown, code and diagrams, none of which a
 * new chat's empty state shows, so it loads on demand. Focusing or hovering the composer starts
 * the download before the first message is sent; an existing chat shows the loading line until it
 * arrives.
 */
const loadMothershipChat = () =>
  import('@/app/workspace/[workspaceId]/home/components/mothership-chat/mothership-chat')
const MothershipChat = dynamic(() => loadMothershipChat().then((m) => m.MothershipChat), {
  loading: () => (
    <div className='mt-[var(--workspace-content-title-bar-inset)] flex min-h-0 flex-1'>
      <LoadingStatus>Loading chat…</LoadingStatus>
    </div>
  ),
})
/**
 * Home's sections under the composer and Customize Home, loaded on demand so the composer paints
 * without them.
 */
const loadOrganizationHomeSections = () =>
  import('@/app/workspace/[workspaceId]/home/components/organization-home-sections')
const WorkspaceHomeSections = dynamic(
  () => loadOrganizationHomeSections().then((m) => m.WorkspaceHomeSections),
  { loading: () => null }
)
const OrganizationHomeCustomize = dynamic(
  () => loadOrganizationHomeSections().then((m) => m.OrganizationHomeCustomize),
  { loading: () => null }
)
/** Home's sections outside an organization: Recents and recently visited, none of org Home's parts. */
const HomeSections = dynamic(
  () =>
    import('@/app/o/[organizationId]/home/components/home-sections').then((m) => m.HomeSections),
  { loading: () => null }
)

interface OrganizationPartProps {
  context: Promise<OrganizationSurfaceContext | null>
}

function OrganizationSections({
  context,
  workspaceId,
}: OrganizationPartProps & { workspaceId: string }) {
  const resolved = use(context)
  return resolved ? (
    <WorkspaceHomeSections context={resolved} workspaceId={workspaceId} />
  ) : (
    <HomeSections workspaceId={workspaceId} />
  )
}

function OrganizationCustomize({ context }: OrganizationPartProps) {
  const resolved = use(context)
  return resolved && <OrganizationHomeCustomize context={resolved} />
}
const prefetchMothershipChat = () => {
  loadMothershipChat().catch(() => {})
}

interface HomeProps {
  chatId?: string
  userName?: string
  userId?: string
  /**
   * The workspace's organization, or null when the viewer is not its member: Home then shows its
   * Recents and widgets. A promise, so Home renders without waiting for it.
   */
  organizationContext?: Promise<OrganizationSurfaceContext | null>
}

export function Home(props: HomeProps) {
  const isRestoredChatEntry = useRestoredChatEntry({ chatId: props.chatId })
  if (isRestoredChatEntry) return <HomeFallback />
  return (
    <PermissionAccessBoundary configKey='hideCopilot'>
      <HomeContent {...props} />
    </PermissionAccessBoundary>
  )
}

function HomeContent({ chatId, userName, userId, organizationContext }: HomeProps) {
  useOAuthReturnRouter()
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const router = useRouter()
  const queryClient = useQueryClient()
  const controller = useResourcePanelController()
  const firstName = userName?.split(' ')[0] ?? ''
  const posthog = usePostHog()
  const posthogRef = useRef(posthog)
  posthogRef.current = posthog
  const planEnabled = useFeatureFlag('mothership-plan-mode')
  const [selectedMode, setSelectedMode] = useState<'agent' | 'plan'>('agent')
  const [initialPrompt, setInitialPrompt] = useState('')
  const hasCheckedLandingStorageRef = useRef(false)
  const initialViewInputRef = useRef<HTMLDivElement>(null)

  const [isInputEntering, setIsInputEntering] = useState(false)

  useEffect(() => {
    if (hasCheckedLandingStorageRef.current) return
    hasCheckedLandingStorageRef.current = true

    const prompt = LandingPromptStorage.consume()
    if (prompt) {
      logger.info('Retrieved landing page prompt, populating home input')
      setInitialPrompt(prompt)
    }
  }, [])

  const wasSendingRef = useRef(false)

  const { mutate: markRead } = useMarkMothershipChatRead(workspaceId)

  const chat = useChat(
    workspaceId,
    chatId,
    getMothershipUseChatOptions({
      ...(!chatId ? { requestMode: selectedMode } : {}),
      onResourceEvent: controller.onResourceEvent,
      activeResourceState: controller.activeResourceState,
      onRequestStarted: ({ requestId, userMessageId }) => {
        captureEvent(posthogRef.current, 'task_request_started', {
          workspace_id: workspaceId,
          view: 'mothership',
          request_id: requestId,
          user_message_id: userMessageId,
        })
      },
    })
  )

  const {
    messages,
    isChatHistoryPending,
    retryChatHistory,
    isRetryingChatHistory,
    error,
    isSending,
    sendMessage,
    stopGeneration,
    resolvedChatId,
    removeResource,
    messageQueue,
    removeFromQueue,
    sendNow,
    editQueuedMessage,
    cancelQueueEdit,
    editingQueuedId,
    dispatchingHeadId,
    getCurrentRequestId,
  } = chat
  useChatErrorToast({ error })
  const panel = useChatResourcePanel(chat, controller)
  const {
    isResourceCollapsed,
    skipResourceTransition,
    addResourceFromUser,
    prepareResourceViewForAgentTurn,
  } = panel

  useEffect(() => {
    wasSendingRef.current = false
    if (resolvedChatId) markRead(resolvedChatId)
  }, [resolvedChatId, markRead])
  useEffect(() => {
    if (wasSendingRef.current && !isSending && resolvedChatId) markRead(resolvedChatId)
    wasSendingRef.current = isSending
  }, [isSending, resolvedChatId, markRead])

  const handleStopGeneration = useCallback(() => {
    captureEvent(posthogRef.current, 'task_generation_aborted', {
      workspace_id: workspaceId,
      view: 'mothership',
      request_id: getCurrentRequestId(),
    })
    void stopGeneration().catch(() => {})
  }, [workspaceId, getCurrentRequestId, stopGeneration])

  const handleSubmit = useCallback(
    async (text: string, fileAttachments?: FileAttachmentForApi[], contexts?: ChatContext[]) => {
      const trimmed = text.trim()
      if (!trimmed && !(fileAttachments && fileAttachments.length > 0)) return

      captureEvent(posthogRef.current, 'task_message_sent', {
        workspace_id: workspaceId,
        has_attachments: !!(fileAttachments && fileAttachments.length > 0),
        has_contexts: !!(contexts && contexts.length > 0),
        is_new_task: !chatId,
      })

      if (initialViewInputRef.current) {
        setIsInputEntering(true)
      }

      prepareResourceViewForAgentTurn()
      sendMessage(trimmed || 'Analyze the attached file(s).', fileAttachments, contexts)
    },
    [workspaceId, chatId, prepareResourceViewForAgentTurn, sendMessage]
  )

  /**
   * Handles cross-surface send requests (terminal/console "Fix in Chat", the
   * log "Troubleshoot in Chat" action). `preventDefault` claims the event so a
   * producer that dispatched it while this chat is mounted knows a live chat
   * consumed the message and skips its navigate-and-persist fallback.
   */
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<MothershipSendMessageDetail>).detail
      if (!detail?.message) return
      e.preventDefault()
      prepareResourceViewForAgentTurn()
      const { content, fileAttachments, contexts, ...sendOptions } = sendPayload({
        ...detail,
        content: detail.message,
      })
      sendMessage(content, fileAttachments, contexts, {
        ...sendOptions,
        ...(detail.resumeUserMessageId ? { resumeUserMessageId: detail.resumeUserMessageId } : {}),
      })
    }
    window.addEventListener(MOTHERSHIP_SEND_MESSAGE_EVENT, handler)
    return () => window.removeEventListener(MOTHERSHIP_SEND_MESSAGE_EVENT, handler)
  }, [prepareResourceViewForAgentTurn, sendMessage])

  /**
   * Consumes a one-shot handoff left by another surface and applies it to this
   * fresh chat. Two shapes arrive here: a message handoff (e.g. "Troubleshoot in
   * Chat" on an errored log) is auto-sent with its contexts attached; a
   * chip-only handoff (highlight-to-chat from the standalone Files/Tables pages)
   * seeds reference chips and sends nothing.
   *
   * Only the cross-route path lands here — when a chat is already mounted the
   * events deliver directly. Gated to the new-chat surface (`!chatId`): a
   * handoff always targets a fresh chat, so an existing `/chat/[chatId]` mount
   * must never claim it if navigation races. `consume` clears the entry
   * atomically, so it fires at most once even across a StrictMode remount.
   *
   * Chip-only handoffs open each resource directly rather than relying on the
   * input's listener being mounted, then dispatch so the input inserts the chip.
   * This effect is declared after `useChat`, so its chat-init `setResources([])`
   * has already flushed and cannot wipe the just-opened resource.
   */
  useEffect(() => {
    if (chatId) return
    const handoff = MothershipHandoffStorage.consume(workspaceId)
    if (!handoff) return
    if (handoff.message) {
      prepareResourceViewForAgentTurn()
      const { content, fileAttachments, contexts, ...sendOptions } = sendPayload({
        ...handoff,
        content: handoff.message,
      })
      sendMessage(content, fileAttachments, contexts, {
        ...sendOptions,
        ...(handoff.resumeUserMessageId
          ? { resumeUserMessageId: handoff.resumeUserMessageId }
          : {}),
      })
      return
    }
    const contexts = handoff.contexts ?? []
    for (const context of contexts) handleContextAdd(context)
    addMothershipContexts(contexts)
    // `handleContextAdd` is omitted: it is a new function every render.
  }, [chatId, workspaceId, prepareResourceViewForAgentTurn, sendMessage])

  function resolveResourceFromContext(
    context: ChatContext
  ): { type: MothershipResourceType; id: string } | null {
    switch (context.kind) {
      case 'workflow':
      case 'current_workflow':
        return context.workflowId ? { type: 'workflow', id: context.workflowId } : null
      case 'knowledge':
        return context.knowledgeId ? { type: 'knowledgebase', id: context.knowledgeId } : null
      case 'table':
        return context.tableId ? { type: 'table', id: context.tableId } : null
      case 'table_selection':
        return context.tableId ? { type: 'table', id: context.tableId } : null
      case 'file':
        return context.fileId ? { type: 'file', id: context.fileId } : null
      case 'file_selection':
        return context.fileId ? { type: 'file', id: context.fileId } : null
      case 'dashboard':
        return { type: 'dashboard', id: context.dashboardId }
      default:
        return null
    }
  }

  /**
   * Tab title for the resource a chip opens. A selection chip's label describes
   * the selection (`notes.md:12-40`, `Sales (3 rows)`) but the tab shows the
   * whole file/table, so title it from the resource name the context carries.
   */
  function resourceTitleForContext(context: ChatContext): string {
    if (context.kind === 'file_selection') return context.fileName
    if (context.kind === 'table_selection') return context.tableName
    return context.label
  }

  function handleContextAdd(context: ChatContext) {
    const resolved = resolveResourceFromContext(context)
    if (resolved) {
      addResourceFromUser({ ...resolved, title: resourceTitleForContext(context) })
    }
  }

  function handleInitialContextRemove(context: ChatContext, remaining: ChatContext[]) {
    const resolved = resolveResourceFromContext(context)
    if (!resolved) return
    // A whole-file chip and one or more of its selection chips (or several
    // selections of the same file/table) all resolve to the same resource tab.
    // Only close the tab once no remaining chip still references it, so removing
    // one of several chips doesn't yank a slideover the others still point at.
    const stillReferenced = remaining.some((other) => {
      const otherResolved = resolveResourceFromContext(other)
      return otherResolved?.type === resolved.type && otherResolved.id === resolved.id
    })
    if (stillReferenced) return
    removeResource(resolved)
  }

  function openWorkspaceResource(resource: MothershipResource) {
    addResourceFromUser(resource)
  }

  /**
   * Opens the resource a message chip points at, resolving it first. A chip may
   * carry only a filename — the agent names a file before the client has read
   * it — so a cached miss is re-read once before giving up. What still
   * resolves to nothing opens nothing, rather than a tab that cannot be
   * viewed or removed.
   */
  async function handleWorkspaceResourceSelect(ref: WorkspaceResourceRef) {
    const immediate = readCachedWorkspaceResourceRef(queryClient, workspaceId, ref)
    if (immediate) {
      openWorkspaceResource(immediate)
      return
    }
    if (ref.type !== 'file') return

    // `fresh` forces the reads this branch exists for — what is cached already
    // failed to resolve. A failed read rejects, and this handler is invoked as a
    // void callback, so failure becomes `undefined` rather than an unhandled
    // rejection — distinct from `null`, so "we could not look" is never
    // reported as "it is not there".
    const resolved = await fetchWorkspaceResourceRef(queryClient, workspaceId, ref, {
      fresh: true,
    }).catch(() => undefined)
    if (resolved) {
      openWorkspaceResource(resolved)
      return
    }
    // The chip looks clickable, so refusing silently reads as a broken button.
    toast.error(
      resolved === null
        ? `Couldn't find "${ref.title}" in this workspace`
        : `Couldn't open "${ref.title}"`
    )
    logger.warn('Ignored a resource chip that did not resolve', {
      type: ref.type,
      title: ref.title,
      hasPath: Boolean(ref.path),
      reachedWorkspace: resolved === null,
    })
  }

  const hasMessages = messages.length > 0
  const showChatSkeleton = Boolean(chatId) && !hasMessages && isChatHistoryPending
  const draftScopeKey = `${workspaceId}:${chatId ?? 'new'}`

  // The empty state is the chat pane's content, not a layout of its own. It
  // used to return early, which meant the resource panel and its toggle did
  // not exist until the first message — so there was no way to open a resource
  // while composing the very prompt that needed one.
  const showEmptyState = !hasMessages && !showChatSkeleton && !retryChatHistory

  return (
    <ChatResourcePanel
      workspaceId={workspaceId}
      chat={chat}
      panel={panel}
      header={
        showEmptyState ? undefined : (
          <ChatHeader
            owner={workspaceId}
            chatId={resolvedChatId}
            // A chat started here keeps this surface mounted, so only a chat's own route can start over by navigating.
            onNew={chatId ? () => router.push(`/workspace/${workspaceId}/home`) : undefined}
          />
        )
      }
    >
      <div className='relative flex min-h-0 min-w-0 flex-1 flex-col md:min-w-[min(480px,50%)]'>
        {showEmptyState && (
          <div
            className={cn(
              'z-10',
              RESOURCE_HEADER_CLASSES.overlay,
              // Collapsed, the panel's opener overlays this corner, so the chip
              // yields the fixed reserve; open, the panel ends its own tab row
              // and the chip takes the standard end inset itself.
              isResourceCollapsed
                ? RESOURCE_HEADER_CLASSES.adjacentEndPosition
                : RESOURCE_HEADER_CLASSES.endPosition,
              skipResourceTransition
                ? 'transition-none'
                : 'transition-[right] duration-200 [transition-timing-function:cubic-bezier(0.25,0.1,0.25,1)]'
            )}
          >
            <CreditsChip />
          </div>
        )}
        {showEmptyState ? (
          <OrganizationLanding
            firstName={firstName || undefined}
            action={
              organizationContext && (
                <Suspense fallback={null}>
                  <OrganizationCustomize context={organizationContext} />
                </Suspense>
              )
            }
          >
            <ChatPlanNotice />
            <div
              ref={initialViewInputRef}
              className='relative w-full *:max-w-none'
              onFocus={prefetchMothershipChat}
              onPointerEnter={prefetchMothershipChat}
            >
              <ChatSurfaceProvider
                userId={userId}
                onContextAdd={handleContextAdd}
                onContextRemove={handleInitialContextRemove}
              >
                <UserInput
                  requestMode={selectedMode}
                  onPlanChange={
                    planEnabled
                      ? () => setSelectedMode((mode) => (mode === 'plan' ? 'agent' : 'plan'))
                      : undefined
                  }
                  defaultValue={initialPrompt}
                  draftScopeKey={draftScopeKey}
                  onSubmit={handleSubmit}
                  isSending={isSending}
                  onStopGeneration={handleStopGeneration}
                />
              </ChatSurfaceProvider>
            </div>
            {organizationContext ? (
              <Suspense fallback={null}>
                <OrganizationSections context={organizationContext} workspaceId={workspaceId} />
              </Suspense>
            ) : (
              <HomeSections workspaceId={workspaceId} />
            )}
          </OrganizationLanding>
        ) : (
          <MothershipChat
            onViewSources={(messageId, requestId) =>
              addResourceFromUser({
                type: 'sources',
                id: 'cited-sources',
                title: 'Sources',
                sources: { messageId, ...(requestId ? { requestId } : {}) },
              })
            }
            workspaceId={workspaceId}
            messages={messages}
            isSending={isSending}
            isLoading={showChatSkeleton}
            onRetryLoad={retryChatHistory}
            isRetryingLoad={isRetryingChatHistory}
            onSubmit={handleSubmit}
            onStopGeneration={handleStopGeneration}
            messageQueue={messageQueue}
            editingQueuedId={editingQueuedId}
            dispatchingHeadId={dispatchingHeadId}
            onRemoveQueuedMessage={removeFromQueue}
            onSendQueuedMessage={sendNow}
            onEditQueuedMessage={editQueuedMessage}
            onCancelQueueEdit={cancelQueueEdit}
            userId={userId}
            chatId={resolvedChatId}
            onContextAdd={handleContextAdd}
            onWorkspaceResourceSelect={handleWorkspaceResourceSelect}
            draftScopeKey={draftScopeKey}
            animateInput={isInputEntering}
            onInputAnimationEnd={isInputEntering ? () => setIsInputEntering(false) : undefined}
            initialScrollBlocked={panel.initialScrollBlocked}
            reserveResourceHeader={false}
          />
        )}
      </div>
    </ChatResourcePanel>
  )
}
