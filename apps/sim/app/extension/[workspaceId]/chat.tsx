'use client'

import { type ReactNode, useCallback, useRef, useState } from 'react'
import { ChipModal, ChipModalHeader, cn, FieldError, toast } from '@sim/emcn'
import { generateId } from '@sim/utils/id'
import { useQueryClient } from '@tanstack/react-query'
import { useQueryState, useQueryStates } from 'nuqs'
import { EmptyChatHeading } from '@/components/home'
import { chatResourceLocation } from '@/lib/mothership/resources/location'
import type { WorkspaceResourceRef } from '@/lib/mothership/resources/types'
import { workspaceResourcePath } from '@/lib/resources'
import { ExtensionHeader } from '@/app/extension/[workspaceId]/header'
import {
  extensionChatParam,
  extensionSourceParams,
} from '@/app/extension/[workspaceId]/search-params'
import { useExtensionComposer } from '@/app/extension/hooks/use-composer'
import { useExtensionIdentity } from '@/app/extension/providers'
import { MothershipChat } from '@/app/workspace/[workspaceId]/home/components/mothership-chat/mothership-chat'
import { SourcesResourceContent } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/sources-resource-content'
import { useChat } from '@/app/workspace/[workspaceId]/home/hooks/use-chat'
import { useChatErrorToast } from '@/app/workspace/[workspaceId]/home/hooks/use-chat-error-toast'
import { fetchWorkspaceResourceRef } from '@/app/workspace/[workspaceId]/home/resolve-resource-ref'
import type { FileAttachmentForApi } from '@/app/workspace/[workspaceId]/home/types'
import { useMothershipChats } from '@/hooks/queries/mothership-chats'
import { VoiceInputPermissionContext } from '@/hooks/use-voice-input'
import type { ChatContext } from '@/stores/panel'

interface ExtensionChatProps {
  workspaceId: string
  workspaceName: string
  /** The workspace's failed background read, shown under the header. */
  loadError?: ReactNode
}

export function ExtensionChat({ workspaceId, workspaceName, loadError }: ExtensionChatProps) {
  const { userId } = useExtensionIdentity()
  const history = useMothershipChats(workspaceId)
  const queryClient = useQueryClient()
  const [sourceParams, setSourceParams] = useQueryStates(extensionSourceParams)
  const [selectedChatId, setSelectedChatId] = useQueryState(
    extensionChatParam.key,
    extensionChatParam.parser
  )
  const [captureChatId, setCaptureChatId] = useState(selectedChatId)
  const [composerKey, setComposerKey] = useState(generateId)
  if (captureChatId !== selectedChatId) {
    setCaptureChatId(selectedChatId)
    setComposerKey(generateId())
  }
  const fileDropTarget = useRef<HTMLElement>(null)
  const composer = useExtensionComposer(composerKey)
  const chat = useChat(workspaceId, selectedChatId ?? undefined, {
    apiPath: '/api/mothership/chat',
    stopPath: '/api/mothership/chat/stop',
    projectsDesktopTabs: false,
    onChatIdResolved: (chatId) => {
      setCaptureChatId(chatId)
      void setSelectedChatId(chatId)
    },
  })
  useChatErrorToast({ error: chat.error })
  const appHref = `/workspace/${encodeURIComponent(workspaceId)}/${chat.resolvedChatId ? `chat/${encodeURIComponent(chat.resolvedChatId)}` : 'home'}`
  const sourceMessage = chat.messages.find(
    (message) =>
      message.role === 'assistant' &&
      (message.id === sourceParams['source-message'] ||
        (sourceParams['source-request'] && message.requestId === sourceParams['source-request']))
  )
  const closeSources = () =>
    void setSourceParams({ 'source-message': null, 'source-request': null }, { history: 'replace' })

  async function openResource(reference: WorkspaceResourceRef) {
    const destination = window.open('about:blank', '_blank')
    if (!destination) {
      toast.error("Couldn't open resource", { description: 'Allow pop-ups for Sim' })
      return
    }
    destination.opener = null
    try {
      const resource = await fetchWorkspaceResourceRef(queryClient, workspaceId, reference, {
        fresh: true,
      })
      if (!resource) {
        destination.close()
        toast.error(`Couldn't find "${reference.title}" in this workspace`)
        return
      }
      const location = chatResourceLocation(resource, workspaceId)
      destination.location.replace(
        location
          ? workspaceResourcePath(location)
          : `${appHref}?resource=${encodeURIComponent(resource.id)}`
      )
    } catch {
      destination.close()
      toast.error("Couldn't open resource")
    }
  }

  const selectChat = (chatId: string | null) => {
    closeSources()
    void setSelectedChatId(chatId)
  }
  const { sendMessage, stopGeneration } = chat
  const stop = useCallback(() => {
    void stopGeneration()
  }, [stopGeneration])
  const submit = useCallback(
    (message: string, files?: FileAttachmentForApi[], contexts?: ChatContext[], reference = true) =>
      composer.prepareSubmission(
        message,
        contexts,
        (submission) => {
          void sendMessage(submission.message, files, submission.contexts)
          composer.onSubmitted()
        },
        reference
      ),
    [composer.prepareSubmission, sendMessage, composer.onSubmitted]
  )

  return (
    <VoiceInputPermissionContext value={composer.openMicrophoneSettings}>
      <main
        ref={fileDropTarget}
        className='ph-no-capture flex h-dvh min-w-0 flex-col overflow-hidden bg-[var(--bg)] text-[var(--text-primary)]'
      >
        <ExtensionHeader
          workspaceId={workspaceId}
          scopeName={workspaceName}
          history={history}
          chatId={chat.resolvedChatId}
          onSelectChat={selectChat}
          appHref={appHref}
        />
        {loadError && <div className='px-3 pt-2'>{loadError}</div>}
        {composer.captureError && (
          <FieldError className='px-3 py-2'>{composer.captureError}</FieldError>
        )}
        {!selectedChatId && chat.messages.length === 0 && <EmptyChatHeading />}
        <MothershipChat
          onNavigateToChat={selectChat}
          workspaceId={workspaceId}
          userId={userId}
          chatId={chat.resolvedChatId}
          messages={chat.messages}
          isSending={chat.isSending}
          isLoading={
            Boolean(selectedChatId) && chat.messages.length === 0 && chat.isChatHistoryPending
          }
          onRetryLoad={chat.retryChatHistory}
          isRetryingLoad={chat.isRetryingChatHistory}
          chatUnavailable={
            chat.isChatUnavailable ? { onNewChat: () => selectChat(null) } : undefined
          }
          onSubmit={(message, files, contexts) => submit(message, files, contexts, false)}
          onComposerSubmit={submit}
          onStopGeneration={stop}
          messageQueue={chat.messageQueue}
          editingQueuedId={chat.editingQueuedId}
          dispatchingHeadId={chat.dispatchingHeadId}
          onRemoveQueuedMessage={chat.removeFromQueue}
          onSendQueuedMessage={chat.sendNow}
          onEditQueuedMessage={chat.editQueuedMessage}
          onCancelQueueEdit={chat.cancelQueueEdit}
          onViewSources={(messageId, requestId) =>
            void setSourceParams(
              { 'source-message': messageId, 'source-request': requestId ?? null },
              { history: 'push' }
            )
          }
          onWorkspaceResourceSelect={(resource) => void openResource(resource)}
          composerKey={composerKey}
          fileDropTarget={fileDropTarget}
          draftScopeKey={`extension:${userId}:${workspaceId}:${selectedChatId ?? 'new'}`}
          composerAttachments={composer.attachments}
          composerResourceActions={composer.resourceActions}
          composerToolbarActions={composer.toolbarActions}
          layout='copilot-view'
          className={cn('h-auto min-h-0', (selectedChatId || chat.messages.length > 0) && 'flex-1')}
        />
        <ChipModal
          open={Boolean(sourceMessage)}
          onOpenChange={(open) => {
            if (!open) closeSources()
          }}
          srTitle='Cited sources'
          size='sm'
        >
          <ChipModalHeader onClose={closeSources}>Cited sources</ChipModalHeader>
          {sourceMessage && (
            <div className='h-[60dvh] min-h-0'>
              <SourcesResourceContent
                chatId={chat.resolvedChatId}
                resource={{
                  id: 'cited-sources',
                  type: 'sources',
                  title: 'Sources',
                  sources: {
                    messageId: sourceMessage.id,
                    ...(sourceParams['source-request']
                      ? { requestId: sourceParams['source-request'] }
                      : {}),
                  },
                }}
              />
            </div>
          )}
        </ChipModal>
      </main>
    </VoiceInputPermissionContext>
  )
}
