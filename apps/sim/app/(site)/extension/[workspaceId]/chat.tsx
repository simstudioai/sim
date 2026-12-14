'use client'

import { useCallback, useRef, useState } from 'react'
import { ChipModal, ChipModalHeader, cn, toast } from '@sim/emcn-legacy'
import { generateId } from '@sim/utils/id'
import { useQueryClient } from '@tanstack/react-query'
import { useQueryState, useQueryStates } from 'nuqs'
import { MothershipChat } from '@/components/mothership-chat/mothership-chat/mothership-chat'
import { SourcesResourceContent } from '@/components/mothership-chat/mothership-view/components/resource-content/components/sources-resource-content'
import { fetchWorkspaceResourceRef } from '@/components/mothership-chat/resolve-resource-ref'
import type { FileAttachmentForApi } from '@/lib/mothership/chat/types'
import type { WorkspaceResourceRef } from '@/lib/mothership/resources/types'
import { organizationRoutes } from '@/lib/navigation/paths'
import { isWorkspaceResourceKind, workspaceResourcePath } from '@/lib/resources'
import { ExtensionHeader } from '@/app/(site)/extension/[workspaceId]/header'
import {
  extensionChatParam,
  extensionSourceParams,
} from '@/app/(site)/extension/[workspaceId]/search-params'
import { useExtensionComposer } from '@/app/(site)/extension/hooks/use-composer'
import { useExtensionIdentity } from '@/app/(site)/extension/providers'
import { useChat } from '@/hooks/mothership-chat/use-chat'
import { useMothershipChats } from '@/hooks/queries/mothership-chats'
import { VoiceInputPermissionContext } from '@/hooks/use-voice-input'
import type { ChatContext } from '@/stores/panel'

interface ExtensionChatProps {
  workspaceId: string
  /** The organization whose chat pages open this workspace's chats in Sim. */
  organizationId: string
  workspaceName: string
}

export function ExtensionChat({ workspaceId, organizationId, workspaceName }: ExtensionChatProps) {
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
    notificationRoute: (chatId) => organizationRoutes(organizationId).chat(chatId),
    onChatIdResolved: (chatId) => {
      setCaptureChatId(chatId)
      void setSelectedChatId(chatId)
    },
  })
  const routes = organizationRoutes(organizationId)
  const appHref = chat.resolvedChatId ? routes.chat(chat.resolvedChatId) : routes.newChat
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
      toast.error('Allow pop-ups to open this resource in Sim.')
      return
    }
    destination.opener = null
    try {
      const resource = await fetchWorkspaceResourceRef(queryClient, workspaceId, reference, {
        fresh: true,
      })
      if (!resource) {
        destination.close()
        toast.error(`"${reference.title}" was not found in this workspace`)
        return
      }
      const kind =
        resource.type === 'knowledgebase'
          ? 'knowledge'
          : resource.type === 'filefolder'
            ? 'folder'
            : resource.type
      destination.location.replace(
        isWorkspaceResourceKind(kind)
          ? workspaceResourcePath(workspaceId, kind, resource.id)
          : `${appHref}?${new URLSearchParams({ resource: resource.id })}`
      )
    } catch {
      destination.close()
      toast.error('Failed to open this resource. Try again.')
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
        className='ph-no-capture flex h-dvh min-w-0 flex-col overflow-hidden bg-[var(--bg)] text-[var(--text-body)]'
      >
        <ExtensionHeader
          workspaceId={workspaceId}
          scopeName={workspaceName}
          history={history}
          chatId={chat.resolvedChatId}
          onSelectChat={selectChat}
          appHref={appHref}
        />
        {chat.error && (
          <p role='alert' className='px-3 py-2 text-[var(--text-error)] text-caption'>
            {chat.error}
          </p>
        )}
        {composer.captureError && (
          <p role='alert' className='px-3 py-2 text-[var(--text-error)] text-caption'>
            {composer.captureError}
          </p>
        )}
        {!selectedChatId && chat.messages.length === 0 && (
          <div className='flex flex-1 items-center justify-center px-5'>
            <h1 className='text-lg'>How can I help?</h1>
          </div>
        )}
        <MothershipChat
          onNavigateToChat={selectChat}
          workspaceId={workspaceId}
          userId={userId}
          chatId={chat.resolvedChatId}
          messages={chat.messages}
          isSending={chat.isSending}
          isReconnecting={chat.isReconnecting}
          isLoading={
            Boolean(selectedChatId) && chat.messages.length === 0 && chat.isChatHistoryPending
          }
          onSubmit={(message, files, contexts) => submit(message, files, contexts, false)}
          onComposerSubmit={submit}
          onStopGeneration={stop}
          onRetryMessage={chat.retryMessage}
          onDismissMessage={chat.dismissMessage}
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
          composerModelSelectorOptions={composer.modelSelectorOptions}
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
