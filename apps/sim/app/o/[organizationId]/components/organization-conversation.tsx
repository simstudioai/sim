'use client'

import {
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { ChipModal, ChipModalHeader, cn, toast } from '@sim/emcn'
import { toRecord } from '@sim/utils/object'
import { useQueryClient } from '@tanstack/react-query'
import dynamic from 'next/dynamic'
import { createSerializer, useQueryStates } from 'nuqs'
import { AssistantActionReviewProvider } from '@/components/assistant-actions'
import { ChatFallback, EmptyChatHeading, HomeFallback, HomeFrame } from '@/components/home'
import { LoadingStatus } from '@/components/ui'
import { toastError } from '@/lib/api/client/error-toast'
import { requestJson } from '@/lib/api/client/request'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { getWorkspaceHostContextContract } from '@/lib/api/contracts/workspaces'
import { BrowserStorage, MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import { createSearchResource } from '@/lib/mothership/resources/search'
import { organizationRoutes } from '@/lib/navigation/paths'
import { isWorkspaceResourceKind, workspaceResourcePath } from '@/lib/resources'
import { assertMultiFileUploadAdmission } from '@/lib/uploads/client/admission'
import {
  ASSISTANT_IMAGE_MAX_BYTES,
  ASSISTANT_IMAGE_MAX_COUNT,
  ASSISTANT_IMAGE_MAX_TOTAL_BYTES,
  ASSISTANT_UNSUPPORTED_FILES_TOAST_ID,
  isAssistantImageType,
} from '@/lib/uploads/shared/assistant-images'
import { StandaloneConversationMain } from '@/app/o/[organizationId]/components/standalone-conversation-main'
import {
  CustomizeHomeMenu,
  useHomeWidgetChoices,
} from '@/app/o/[organizationId]/home/components/home-widgets'
import { organizationDraftKey } from '@/app/o/[organizationId]/home/drafts'
import {
  organizationHomeParsers,
  organizationHomeUrlKeys,
} from '@/app/o/[organizationId]/home/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { ChatHeader } from '@/app/workspace/[workspaceId]/home/components/chat-header'
import { ChatResourcePanel } from '@/app/workspace/[workspaceId]/home/components/chat-resource-panel'
import { ChatSurfaceProvider } from '@/app/workspace/[workspaceId]/home/components/chat-surface-context'
import { ComposerScrollArea } from '@/app/workspace/[workspaceId]/home/components/composer-scroll-area'
import { SourceOpenSurfaceProvider } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import { SearchIntegrationConnection } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags/search-integration-connection'
import {
  MothershipChat,
  prefetchMothershipChat,
} from '@/app/workspace/[workspaceId]/home/components/mothership-chat'
import {
  UserInput,
  type UserInputHandle,
} from '@/app/workspace/[workspaceId]/home/components/user-input'
import {
  getMothershipUseChatOptions,
  useChat,
} from '@/app/workspace/[workspaceId]/home/hooks/use-chat'
import { useChatErrorToast } from '@/app/workspace/[workspaceId]/home/hooks/use-chat-error-toast'
import {
  useChatResourcePanel,
  useResourcePanelController,
} from '@/app/workspace/[workspaceId]/home/hooks/use-resource-panel'
import { useRestoredChatEntry } from '@/app/workspace/[workspaceId]/home/hooks/use-restored-chat-entry'
import { fetchWorkspaceResourceRef } from '@/app/workspace/[workspaceId]/home/resolve-resource-ref'
import {
  resourceParam,
  searchFilterParsers,
  searchFiltersFromParams,
} from '@/app/workspace/[workspaceId]/home/search-params'
import type {
  ChatRequestMode,
  FileAttachmentForApi,
  WorkspaceResourceRef,
} from '@/app/workspace/[workspaceId]/home/types'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { useMarkMothershipChatRead } from '@/hooks/queries/mothership-chats'
import { COMPOSER_PROMPT_PLACEHOLDER } from '@/hooks/use-animated-placeholder'
import type { PrepareChatSubmission } from '@/hooks/use-composer-submission'
import { useHydrated } from '@/hooks/use-hydrated'
import { useMothershipDraftsStore } from '@/stores/mothership-drafts/store'
import type { ChatContext } from '@/stores/panel'

const loadHomeSections = () => import('@/app/o/[organizationId]/home/components/home-sections')
/** What Home shows under the composer, loaded with the landing of the conversation on screen. */
const HomeSections = dynamic(() => loadHomeSections().then((m) => m.HomeSections), {
  loading: () => null,
})
/** The cited-sources view, which only the extension's modal opens, after a reply cites sources. */
const SourcesResourceContent = dynamic(
  () =>
    import('@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/sources-resource-content').then(
      (m) => m.SourcesResourceContent
    ),
  { loading: () => <LoadingStatus>Loading sources…</LoadingStatus> }
)

export interface OrganizationSummaryRequest {
  id: string
  message: string
  assistantSearch: WorkspaceSearchFilters
}

const serializeSearchConversation = createSerializer({
  ...organizationHomeParsers,
  ...searchFilterParsers,
  [resourceParam.key]: resourceParam.parser,
})

interface OrganizationConversationProps {
  active?: boolean
  summaryRequest?: OrganizationSummaryRequest
  onSummaryConsumed?: (id: string) => void
  userName?: string
  chatId?: string
  requestMode: ChatRequestMode
  /** Home's top bar over the landing: the mode tabs. A chat shows its title instead. */
  header?: ReactNode
  panelOptions?: {
    /** The Chrome new tab's Home layout, with the new tab extension's origins for Most visited. */
    homeLayout?: { origins: readonly string[] }
    header: ReactNode
    attachments?: ReactNode
    resourceActions?: ReactNode
    toolbarActions?: ReactNode
    onChatIdResolved: (chatId: string) => void
    onNavigateToChat: (chatId: string) => void
    prepareSubmission?: PrepareChatSubmission
    onSubmitted: () => void
    draftNamespace: string
  }
}

/** Shared conversation surface; the destination fixes its intent before the first turn. */
export function OrganizationConversation(props: OrganizationConversationProps) {
  const { organization, viewer, searchAccess, canBuild, mothershipAvailable } =
    useOrganizationContext()
  const isClient = useHydrated()
  const isRestoredChatEntry = useRestoredChatEntry({ chatId: props.chatId })
  // A page that opens onto an existing chat paints its transcript first, so fetch it at once.
  useEffect(() => {
    if (props.chatId) prefetchMothershipChat()
  }, [props.chatId])
  if (
    !mothershipAvailable ||
    (props.requestMode === 'assistant' ? !searchAccess.memberScoped : !canBuild)
  )
    return null
  if (isRestoredChatEntry || !isClient)
    return props.chatId ? <ChatFallback /> : <HomeFallback header={props.header} />
  return (
    <SourceOpenSurfaceProvider surface={props.requestMode === 'assistant' ? 'assistant' : 'agent'}>
      <OrganizationConversationContent
        key={`${viewer.userId}:${organization.id}:${props.chatId ?? 'new'}:${props.panelOptions ? 'panel' : props.requestMode}`}
        {...props}
      />
    </SourceOpenSurfaceProvider>
  )
}

function OrganizationConversationContent({
  userName,
  chatId,
  requestMode: destinationMode,
  header,
  active = true,
  summaryRequest,
  onSummaryConsumed,
  panelOptions,
}: OrganizationConversationProps) {
  const {
    organization,
    canBuild,
    viewer: { userId },
  } = useOrganizationContext()
  const embedded = Boolean(panelOptions)
  const compact = embedded && !panelOptions?.homeLayout
  const planEnabled = useFeatureFlag('mothership-plan-mode')
  const [planning, setPlanning] = useState(false)
  const requestMode =
    destinationMode === 'agent' && !chatId && planEnabled && planning ? 'plan' : destinationMode
  const [searchParams] = useQueryStates(
    { ...organizationHomeParsers, ...searchFilterParsers },
    organizationHomeUrlKeys
  )
  const { q, source, updated, from, to } = searchParams
  const controller = useResourcePanelController({ ownsUrl: active })
  const queryClient = useQueryClient()
  /** Either mode's chat URL keeps Home's query and Search filters, so switching back restores them. */
  const showResolvedChat = (id: string) => {
    const routes = organizationRoutes(organization.id)
    const assistant = destinationMode === 'assistant'
    window.history.replaceState(
      null,
      '',
      serializeSearchConversation(assistant ? routes.searchChat(id) : routes.chat(id), {
        ...searchParams,
        mode: assistant ? 'assistant' : 'agent',
        resource: controller.activeResourceState[0],
      })
    )
  }
  /** A chat admitted while its mode is hidden takes the URL only once that mode is shown again. */
  const hiddenResolvedChatId = useRef<string | null>(null)
  const chat = useChat({ organizationId: organization.id }, chatId, {
    ...getMothershipUseChatOptions({
      requestMode,
      onResourceEvent: controller.onResourceEvent,
      activeResourceState: controller.activeResourceState,
    }),
    ...(panelOptions
      ? { projectsDesktopTabs: false, onChatIdResolved: panelOptions.onChatIdResolved }
      : {
          onChatIdResolved: (id: string) => {
            if (active) showResolvedChat(id)
            else hiddenResolvedChatId.current = id
          },
        }),
  })
  /**
   * Shown again, a mode takes back the URL with its own chat: one admitted while it was hidden, or
   * the one it had before the other mode's chat replaced the URL.
   */
  const showActiveChat = useEffectEvent(() => {
    const id = hiddenResolvedChatId.current ?? chat.resolvedChatId
    hiddenResolvedChatId.current = null
    if (id && !panelOptions) showResolvedChat(id)
  })
  const wasActive = useRef(active)
  useEffect(() => {
    if (active && !wasActive.current) showActiveChat()
    wasActive.current = active
  }, [active])
  const newDraftId = !embedded && destinationMode === 'assistant' ? 'search-assistant' : 'home'
  const draftPrefix = panelOptions ? `${panelOptions.draftNamespace}:` : ''
  const initialDraftKey = `${draftPrefix}${organizationDraftKey(userId, organization.id, chatId ?? newDraftId)}`
  const draftKey = `${draftPrefix}${organizationDraftKey(userId, organization.id, chat.resolvedChatId ?? chatId ?? newDraftId)}`
  /** Moves a draft saved under the old key before the composer's mount-only restore effect reads it. */
  useLayoutEffect(() => {
    if (panelOptions || chatId) return
    const store = useMothershipDraftsStore.getState()
    const legacyKey = organizationDraftKey(userId, organization.id, 'new')
    if (!store.drafts[legacyKey]) return
    const persisted = toRecord(BrowserStorage.getItem<unknown>('organization-chat-mode', null))
    const modes = toRecord(toRecord(persisted.state).modes)
    const legacyMode =
      !canBuild || modes[`${userId}:${organization.id}`] === 'assistant' ? 'assistant' : 'agent'
    if (legacyMode === destinationMode) store.migrateDraft(legacyKey, initialDraftKey)
  }, []) // intentional mount-only migration
  const composerRef = useRef<UserInputHandle>(null)
  const hasChat = Boolean(chatId || chat.messages.length)
  // The landing renders only after hydration, so Next never preloads its sections: start the
  // download on mount, and only where the landing will show (not a chat, not the side panel).
  useEffect(() => {
    if (!hasChat && !compact) loadHomeSections().catch(() => {})
  }, [hasChat, compact])
  const chatHeader =
    hasChat && !embedded ? (
      <ChatHeader
        owner={{ organizationId: organization.id }}
        chatId={chat.resolvedChatId ?? chatId}
      />
    ) : undefined
  const assistantSearchLevel = 'fast'
  const panel = useChatResourcePanel(chat, controller)
  const addResource = panel.addResourceFromUser
  /** Restore an explicitly selected results tab before the first turn; closing it clears the URL. */
  useEffect(() => {
    if (embedded || hasChat || !q.trim()) return
    const resource = createSearchResource({
      scope: { kind: 'organization', organizationId: organization.id },
      query: q.trim(),
      filters: searchFiltersFromParams({ source, updated, from, to }, Date.now()),
    })
    if (
      controller.activeResourceParam !== resource.id ||
      chat.resources.some((entry) => entry.id === resource.id)
    )
      return
    addResource(resource)
  }, [
    hasChat,
    q,
    source,
    updated,
    from,
    to,
    organization.id,
    controller.activeResourceParam,
    chat.resources,
    addResource,
    embedded,
  ])
  const selectResource = async (ref: WorkspaceResourceRef) => {
    if (!ref.workspaceId) {
      toast.error("Couldn't open resource")
      return
    }
    const destination = panelOptions ? window.open('about:blank', '_blank') : null
    if (panelOptions && !destination) {
      toast.error("Couldn't open resource", { description: 'Allow pop-ups for Sim' })
      return
    }
    if (destination) destination.opener = null
    try {
      const host = await requestJson(getWorkspaceHostContextContract, {
        params: { id: ref.workspaceId },
      })
      if (host.hostOrganizationId !== organization.id) {
        destination?.close()
        toast.error("Couldn't open resource", {
          description: "It's in another organization",
        })
        return
      }
      const resource = await fetchWorkspaceResourceRef(queryClient, ref.workspaceId, ref)
      if (!resource) {
        destination?.close()
        toast.error(`Couldn't find "${ref.title}" in its workspace`)
        return
      }
      if (destination) {
        const kind =
          resource.type === 'knowledgebase'
            ? 'knowledge'
            : resource.type === 'filefolder'
              ? 'folder'
              : resource.type
        destination.location.replace(
          isWorkspaceResourceKind(kind)
            ? workspaceResourcePath(ref.workspaceId, kind, resource.id)
            : `/workspace/${encodeURIComponent(ref.workspaceId)}/home?resource=${encodeURIComponent(resource.id)}`
        )
      } else addResource({ ...resource, workspaceId: ref.workspaceId })
    } catch {
      destination?.close()
      toast.error(`Couldn't open "${ref.title}"`, {
        description: 'Check your access and try again',
      })
    }
  }
  const fileDropTarget = useRef<HTMLElement>(null)
  useChatErrorToast({ error: chat.error })
  const { sendMessage } = chat
  const { mutate: markRead } = useMarkMothershipChatRead({ organizationId: organization.id })
  const firstName = userName?.split(' ')[0] ?? ''
  const widgetChoices = useHomeWidgetChoices(active && !hasChat && !compact)

  useEffect(() => {
    if (active && chat.resolvedChatId && !chat.isSending) markRead(chat.resolvedChatId)
  }, [active, chat.resolvedChatId, chat.isSending, markRead])

  const consumedSummary = useRef<string | null>(null)
  useEffect(() => {
    if (!active || !summaryRequest || consumedSummary.current === summaryRequest.id) return
    consumedSummary.current = summaryRequest.id
    onSummaryConsumed?.(summaryRequest.id)
    void sendMessage(summaryRequest.message, undefined, undefined, {
      requestMode: 'assistant',
      assistantSearchLevel,
      assistantSearch: summaryRequest.assistantSearch,
    })
  }, [active, summaryRequest, onSummaryConsumed, sendMessage])

  useEffect(() => {
    if (embedded || chatId) return
    const handoff = MothershipHandoffStorage.consume(
      { organizationId: organization.id },
      undefined,
      requestMode
    )
    if (handoff && (handoff.message || handoff.fileAttachments?.length)) {
      void sendMessage(handoff.message ?? '', handoff.fileAttachments, handoff.contexts, {
        requestMode,
        ...(handoff.resumeUserMessageId
          ? { resumeUserMessageId: handoff.resumeUserMessageId }
          : {}),
        ...(requestMode === 'assistant'
          ? {
              assistantSearchLevel,
            }
          : {}),
        ...(handoff.assistantSearch ? { assistantSearch: handoff.assistantSearch } : {}),
      })
    }
  }, [embedded, chatId, organization.id, requestMode, sendMessage, assistantSearchLevel])

  const send = (
    message: string,
    fileAttachments?: FileAttachmentForApi[],
    contexts?: ChatContext[],
    assistantSearch?: WorkspaceSearchFilters
  ) => {
    if (requestMode !== 'assistant' && !canBuild) return
    if (requestMode !== 'assistant' && !panelOptions) panel.prepareResourceViewForAgentTurn()
    void sendMessage(message, fileAttachments, contexts, {
      requestMode,
      ...(requestMode === 'assistant' ? { assistantSearchLevel } : {}),
      ...(assistantSearch ? { assistantSearch } : {}),
    })
  }
  const submit = (
    text: string,
    attachments: FileAttachmentForApi[] = [],
    contexts?: ChatContext[]
  ) => {
    if (requestMode === 'assistant') {
      if (attachments.some((file) => !isAssistantImageType(file.media_type))) {
        toast.error("Couldn't send message", {
          description: 'Assistant only accepts images',
          id: ASSISTANT_UNSUPPORTED_FILES_TOAST_ID,
        })
        return false
      }
      try {
        assertMultiFileUploadAdmission(
          attachments.map((file) => ({ name: file.filename, size: file.size })),
          {
            maxFiles: ASSISTANT_IMAGE_MAX_COUNT,
            maxFileBytes: ASSISTANT_IMAGE_MAX_BYTES,
            maxTotalBytes: ASSISTANT_IMAGE_MAX_TOTAL_BYTES,
          }
        )
      } catch (error) {
        toastError("Couldn't send message", error)
        return false
      }
    }
    const commit = ({
      message,
      contexts: preparedContexts,
    }: {
      message: string
      contexts?: ChatContext[]
    }) => {
      if (!message && !attachments.length) return false
      send(message, attachments.length ? attachments : undefined, preparedContexts)
      panelOptions?.onSubmitted()
    }
    return panelOptions?.prepareSubmission
      ? panelOptions.prepareSubmission(text.trim(), contexts, commit)
      : commit({ message: text.trim(), contexts })
  }

  const editQueuedMessage = (id: string) => {
    const queued = chat.editQueuedMessage(id)
    if (queued) composerRef.current?.loadQueuedMessage(queued)
    return queued
  }

  /**
   * The composer is memoised, and this component re-renders on every streamed chunk, so its
   * callbacks keep one identity and read the latest chat through a ref.
   */
  const latest = { chat, submit, editQueuedMessage }
  const latestRef = useRef(latest)
  useLayoutEffect(() => {
    latestRef.current = latest
  })
  const getMessages = useCallback(() => latestRef.current.chat.messages, [])
  const handleSubmit = useCallback<typeof submit>(
    (...args) => latestRef.current.submit(...args),
    []
  )
  const handleEditQueuedTail = useCallback(() => {
    const { chat, editQueuedMessage } = latestRef.current
    const tail = chat.messageQueue.at(-1)
    return tail ? Boolean(editQueuedMessage(tail.id)) : false
  }, [])
  const handleSendQueuedHead = useCallback(() => {
    void latestRef.current.chat.sendNow()
  }, [])
  const handleStopGeneration = useCallback(() => {
    void latestRef.current.chat.stopGeneration()
  }, [])
  const togglePlanning = useCallback(() => setPlanning((value) => !value), [])

  const composer = (
    <ChatSurfaceProvider userId={userId} chatId={chat.resolvedChatId}>
      <UserInput
        ref={composerRef}
        organizationId={organization.id}
        requestMode={requestMode}
        draftScopeKey={draftKey}
        fileDropTarget={embedded ? fileDropTarget : undefined}
        attachments={panelOptions?.attachments}
        resourceActions={panelOptions?.resourceActions}
        toolbarActions={panelOptions?.toolbarActions}
        onPlanChange={
          !hasChat && destinationMode === 'agent' && planEnabled ? togglePlanning : undefined
        }
        getMessages={getMessages}
        onEditQueuedTail={handleEditQueuedTail}
        isInitialView={!hasChat && !compact}
        placeholder={
          requestMode === 'assistant'
            ? hasChat
              ? 'Ask a follow-up…'
              : 'Ask about your sources…'
            : compact && !hasChat
              ? COMPOSER_PROMPT_PLACEHOLDER
              : undefined
        }
        isSending={chat.isSending}
        onSubmit={handleSubmit}
        onSendQueuedHead={handleSendQueuedHead}
        onStopGeneration={handleStopGeneration}
      />
    </ChatSurfaceProvider>
  )

  /** The composer before a first message: focusing or hovering it starts loading the chat view. */
  const landingComposer = (
    <div
      className={cn(!compact && '*:max-w-none')}
      onFocus={prefetchMothershipChat}
      onPointerEnter={prefetchMothershipChat}
    >
      {composer}
    </div>
  )

  const content = (
    <div
      className={cn(
        'flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[var(--bg)]',
        !panelOptions && 'md:min-w-[min(480px,50%)]'
      )}
    >
      {hasChat ? (
        <AssistantActionReviewProvider
          organizationId={organization.id}
          chatId={chat.resolvedChatId}
          messages={chat.messages}
          active={chat.isSending}
          enabled={requestMode === 'assistant'}
        >
          <MothershipChat
            reserveResourceHeader={!chatHeader}
            onNavigateToChat={panelOptions?.onNavigateToChat}
            layout={compact ? 'copilot-view' : undefined}
            onViewSources={(messageId, requestId) =>
              addResource({
                type: 'sources',
                id: 'cited-sources',
                title: 'Sources',
                sources: { messageId, ...(requestId ? { requestId } : {}) },
              })
            }
            SearchConnectionComponent={SearchIntegrationConnection}
            messages={chat.messages}
            isSending={chat.isSending}
            isLoading={Boolean(chatId) && !chat.messages.length && chat.isChatHistoryPending}
            onRetryLoad={chat.retryChatHistory}
            isRetryingLoad={chat.isRetryingChatHistory}
            onSubmit={send}
            onStopGeneration={handleStopGeneration}
            messageQueue={chat.messageQueue}
            editingQueuedId={chat.editingQueuedId}
            dispatchingHeadId={chat.dispatchingHeadId}
            onRemoveQueuedMessage={chat.removeFromQueue}
            onSendQueuedMessage={chat.sendNow}
            onEditQueuedMessage={editQueuedMessage}
            onCancelQueueEdit={chat.cancelQueueEdit}
            userId={userId}
            chatId={chat.resolvedChatId}
            composer={composer}
            onWorkspaceResourceSelect={requestMode !== 'assistant' ? selectResource : undefined}
            initialScrollBlocked={!panelOptions && panel.initialScrollBlocked}
            active={active && (embedded || !panel.isPanelFullscreen)}
          />
        </AssistantActionReviewProvider>
      ) : compact ? (
        <>
          <EmptyChatHeading />
          <ComposerScrollArea className='px-3 pb-3'>{landingComposer}</ComposerScrollArea>
        </>
      ) : (
        <HomeFrame
          heading={
            requestMode === 'plan'
              ? `What should we understand and plan${firstName ? `, ${firstName}` : ''}?`
              : undefined
          }
          firstName={firstName || undefined}
          header={header}
          action={<CustomizeHomeMenu choices={widgetChoices} />}
        >
          {landingComposer}
          {active && (
            <HomeSections
              widgets={widgetChoices}
              newTab={
                panelOptions?.homeLayout && {
                  origins: panelOptions.homeLayout.origins,
                  onOpenChat: panelOptions.onNavigateToChat,
                }
              }
            />
          )}
        </HomeFrame>
      )}
    </div>
  )
  if (panelOptions) {
    const sourceResource = chat.resources.find(
      (resource) => resource.type === 'sources' && resource.id === controller.activeResourceParam
    )
    return (
      <StandaloneConversationMain dropTargetRef={fileDropTarget}>
        {panelOptions.header}
        {content}
        <ChipModal
          open={Boolean(sourceResource)}
          onOpenChange={(open) => {
            if (!open) controller.activeResourceState[1](null)
          }}
          srTitle='Cited sources'
          size='sm'
        >
          <ChipModalHeader onClose={() => controller.activeResourceState[1](null)}>
            Cited sources
          </ChipModalHeader>
          {sourceResource && (
            <div className='h-[60dvh] min-h-0'>
              <SourcesResourceContent chatId={chat.resolvedChatId} resource={sourceResource} />
            </div>
          )}
        </ChipModal>
      </StandaloneConversationMain>
    )
  }
  return (
    <ChatResourcePanel
      header={chatHeader}
      allowBuildControls={requestMode !== 'assistant' && canBuild}
      organizationId={organization.id}
      chat={chat}
      panel={panel}
      onSummarize={(message, filters) => send(message, undefined, undefined, filters)}
    >
      {content}
    </ChatResourcePanel>
  )
}
