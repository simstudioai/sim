'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ChipModal, ChipModalHeader, cn, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import { useQueryClient } from '@tanstack/react-query'
import dynamic from 'next/dynamic'
import { createSerializer, useQueryStates } from 'nuqs'
import { AssistantActionReviewProvider } from '@/components/assistant-actions'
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
  isAssistantImageType,
} from '@/lib/uploads/shared/assistant-images'
import { OrganizationLanding } from '@/app/o/[organizationId]/components/organization-landing'
import { HomeRecents } from '@/app/o/[organizationId]/home/components/home-recents'
import {
  CustomizeHomeMenu,
  HomeWidgets,
  useHomeWidgetChoices,
} from '@/app/o/[organizationId]/home/components/home-widgets'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  organizationSearchParsers,
  organizationSearchUrlKeys,
} from '@/app/o/[organizationId]/search/search-params'
import { ChatResourcePanel } from '@/app/workspace/[workspaceId]/home/components/chat-resource-panel'
import { ChatSurfaceProvider } from '@/app/workspace/[workspaceId]/home/components/chat-surface-context'
import { ComposerScrollArea } from '@/app/workspace/[workspaceId]/home/components/composer-scroll-area'
import {
  SourceOpenSurfaceProvider,
  useSearchHistoryActions,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import { SearchIntegrationConnection } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags/search-integration-connection'
import { MothershipChat } from '@/app/workspace/[workspaceId]/home/components/mothership-chat'
import { SourcesResourceContent } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/sources-resource-content'
import { SuggestedActions } from '@/app/workspace/[workspaceId]/home/components/suggested-actions'
import {
  UserInput,
  type UserInputHandle,
} from '@/app/workspace/[workspaceId]/home/components/user-input'
import type { ModelSelectorOptions } from '@/app/workspace/[workspaceId]/home/components/user-input/components/model-selector'
import { HomeFallback } from '@/app/workspace/[workspaceId]/home/home-fallback'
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
import type { PrepareChatSubmission } from '@/hooks/use-composer-submission'
import { useHydrated } from '@/hooks/use-hydrated'
import { useMothershipDraftsStore } from '@/stores/mothership-drafts/store'
import type { ChatContext } from '@/stores/panel'

/** Search's onboarding list, loaded only in assistant mode, which needs Search. */
const GetStarted = dynamic(
  () =>
    import('@/app/o/[organizationId]/home/components/get-started/get-started').then(
      (m) => m.GetStarted
    ),
  { loading: () => null }
)

export interface OrganizationSummaryRequest {
  id: string
  message: string
  assistantSearch: WorkspaceSearchFilters
}

const serializeSearchConversation = createSerializer({
  ...organizationSearchParsers,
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
  header?: ReactNode
  panelOptions?: {
    homeLayout?: boolean
    header: ReactNode
    attachments?: ReactNode
    resourceActions?: ReactNode
    toolbarActions?: ReactNode
    modelSelectorOptions?: ModelSelectorOptions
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
  if (
    !mothershipAvailable ||
    (props.requestMode === 'assistant' ? !searchAccess.memberScoped : !canBuild)
  )
    return null
  if (isRestoredChatEntry || !isClient) return <HomeFallback header={props.header} />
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
    { ...organizationSearchParsers, ...searchFilterParsers },
    organizationSearchUrlKeys
  )
  const { q, source, updated, from, to } = searchParams
  const controller = useResourcePanelController()
  const queryClient = useQueryClient()
  const chat = useChat({ organizationId: organization.id }, chatId, {
    ...getMothershipUseChatOptions({
      requestMode,
      getChatUrl:
        destinationMode === 'assistant'
          ? (id) =>
              serializeSearchConversation(organizationRoutes(organization.id).searchChat(id), {
                ...searchParams,
                mode: active ? 'assistant' : 'search',
                resource: controller.activeResourceState[0],
              })
          : undefined,
      onResourceEvent: controller.onResourceEvent,
      activeResourceState: controller.activeResourceState,
    }),
    ...(panelOptions
      ? { projectsDesktopTabs: false, onChatIdResolved: panelOptions.onChatIdResolved }
      : {}),
  })
  const newDraftId = !embedded && destinationMode === 'assistant' ? 'search-assistant' : 'home'
  const draftPrefix = panelOptions ? `${panelOptions.draftNamespace}:` : ''
  const initialDraftKey = `${draftPrefix}${userId}:organization:${organization.id}:${chatId ?? newDraftId}`
  const draftKey = `${draftPrefix}${userId}:organization:${organization.id}:${chat.resolvedChatId ?? chatId ?? newDraftId}`
  /** Moves a draft saved under an earlier key to this one before the composer reads it. */
  useState(() => {
    const store = useMothershipDraftsStore.getState()
    if (!panelOptions && !chatId) {
      const legacyKey = `${userId}:organization:${organization.id}:new`
      if (store.drafts[legacyKey]) {
        const persisted = toRecord(BrowserStorage.getItem<unknown>('organization-chat-mode', null))
        const modes = toRecord(toRecord(persisted.state).modes)
        const legacyMode =
          !canBuild || modes[`${userId}:${organization.id}`] === 'assistant' ? 'assistant' : 'agent'
        if (legacyMode === destinationMode) store.migrateDraft(legacyKey, initialDraftKey)
      }
    }
    if (initialDraftKey !== draftKey) store.migrateDraft(initialDraftKey, draftKey)
  })
  const composerRef = useRef<UserInputHandle>(null)
  const hasChat = Boolean(chatId || chat.messages.length)
  const assistantSearchLevel = 'fast'
  const panel = useChatResourcePanel(chat, controller, userId)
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
      toast.error('Failed to open this resource')
      return
    }
    const destination = panelOptions ? window.open('about:blank', '_blank') : null
    if (panelOptions && !destination) {
      toast.error('Allow pop-ups to open this resource in Sim.')
      return
    }
    if (destination) destination.opener = null
    try {
      const host = await requestJson(getWorkspaceHostContextContract, {
        params: { id: ref.workspaceId },
      })
      if (host.hostOrganizationId !== organization.id) {
        destination?.close()
        toast.error('This resource is outside this organization.')
        return
      }
      const resource = await fetchWorkspaceResourceRef(queryClient, ref.workspaceId, ref)
      if (!resource) {
        destination?.close()
        toast.error(`"${ref.title}" was not found in its workspace`)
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
      toast.error(`Failed to open "${ref.title}". Check your access and try again.`)
    }
  }
  const fileDropTarget = useRef<HTMLElement>(null)
  useChatErrorToast({ error: chat.error })
  const { recordQuery } = useSearchHistoryActions()
  const { sendMessage } = chat
  const { mutate: markRead } = useMarkMothershipChatRead({ organizationId: organization.id })
  const firstName = userName?.split(' ')[0] ?? ''
  const widgetChoices = useHomeWidgetChoices(
    !hasChat && !compact && !embedded && requestMode !== 'assistant'
  )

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
    if (requestMode === 'assistant') recordQuery(message)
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
        toast.error('Remove unsupported files to use Assistant.')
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
        toast.error(getErrorMessage(error, 'Check the attached images before sending.'))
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

  const composer = (
    <ChatSurfaceProvider userId={userId} chatId={chat.resolvedChatId}>
      <UserInput
        ref={composerRef}
        organizationId={organization.id}
        variant={requestMode === 'assistant' && !compact ? 'search' : 'chat'}
        requestMode={requestMode}
        draftScopeKey={draftKey}
        fileDropTarget={embedded ? fileDropTarget : undefined}
        attachments={panelOptions?.attachments}
        resourceActions={panelOptions?.resourceActions}
        toolbarActions={panelOptions?.toolbarActions}
        modelSelectorOptions={panelOptions?.modelSelectorOptions}
        onPlanChange={
          !hasChat && destinationMode === 'agent' && planEnabled
            ? () => setPlanning((value) => !value)
            : undefined
        }
        getMessages={() => chat.messages}
        onEditQueuedTail={() => {
          const tail = chat.messageQueue.at(-1)
          return tail ? Boolean(editQueuedMessage(tail.id)) : false
        }}
        isInitialView={!hasChat && !compact}
        isSending={chat.isSending}
        onSubmit={submit}
        onSendQueuedHead={() => {
          void chat.sendNow()
        }}
        onStopGeneration={() => {
          void chat.stopGeneration()
        }}
      />
    </ChatSurfaceProvider>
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
            reserveResourceHeader={!header}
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
            onSubmit={send}
            onStopGeneration={() => {
              void chat.stopGeneration()
            }}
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
          />
        </AssistantActionReviewProvider>
      ) : compact ? (
        <>
          <div className='flex flex-1 items-center justify-center px-5'>
            <h1 className='text-lg font-medium tracking-[-0.02em]'>How can I help?</h1>
          </div>
          <ComposerScrollArea className='px-3 pb-3'>{composer}</ComposerScrollArea>
        </>
      ) : (
        <OrganizationLanding
          heading={
            requestMode === 'assistant'
              ? `Search ${organization.name}`
              : requestMode === 'plan'
                ? `What should we understand and plan${firstName ? `, ${firstName}` : ''}?`
                : undefined
          }
          firstName={firstName || undefined}
          action={
            requestMode !== 'assistant' && !embedded ? (
              <CustomizeHomeMenu choices={widgetChoices} />
            ) : undefined
          }
          wordmark={requestMode !== 'assistant'}
        >
          {composer}
          {requestMode !== 'assistant' ? (
            <>
              <SuggestedActions
                organizationId={organization.id}
                onSelectPrompt={(prompt) => composerRef.current?.populatePrompt(prompt)}
              />
              {!embedded && (
                <>
                  <HomeRecents />
                  <HomeWidgets choices={widgetChoices} />
                </>
              )}
            </>
          ) : (
            !embedded && <GetStarted />
          )}
        </OrganizationLanding>
      )}
    </div>
  )
  if (panelOptions) {
    const sourceResource = chat.resources.find(
      (resource) => resource.type === 'sources' && resource.id === controller.activeResourceParam
    )
    return (
      <main
        ref={fileDropTarget}
        className='ph-no-capture flex h-dvh min-w-0 flex-col overflow-hidden bg-[var(--bg)] text-[var(--text-body)]'
      >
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
      </main>
    )
  }
  return (
    <ChatResourcePanel
      header={header}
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
