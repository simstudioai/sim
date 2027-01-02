'use client'

import { useState } from 'react'
import { ChipLink, FieldError, OverflowText } from '@sim/emcn'
import { generateId } from '@sim/utils/id'
import { useQueryState } from 'nuqs'
import { isApiClientError } from '@/lib/api/client/errors'
import { organizationRoutes } from '@/lib/navigation/paths'
import type { OrganizationSurfaceContext } from '@/lib/organizations/surface'
import { ExtensionHeader } from '@/app/extension/[workspaceId]/header'
import { extensionChatParam } from '@/app/extension/[workspaceId]/search-params'
import { useExtensionComposer } from '@/app/extension/hooks/use-composer'
import ExtensionLoading from '@/app/extension/loading'
import { ExtensionSessionExpired, useExtensionIdentity } from '@/app/extension/providers'
import { ExtensionUnavailable } from '@/app/extension/unavailable'
import { OrganizationConversation } from '@/app/o/[organizationId]/components/organization-conversation'
import { canUseOrganizationChats } from '@/app/o/[organizationId]/home/home-redirect'
import { serializeOrganizationHome } from '@/app/o/[organizationId]/home/search-params'
import { OrganizationProvider } from '@/app/o/[organizationId]/providers/organization-provider'
import { resourceParam, resourceUrlKeys } from '@/app/workspace/[workspaceId]/home/search-params'
import type { ChatRequestMode } from '@/app/workspace/[workspaceId]/home/types'
import { SettingsLoader } from '@/app/workspace/[workspaceId]/providers/settings-loader'
import { useOrganizationMothershipChats } from '@/hooks/queries/mothership-chats'
import { useOrganizationSummary } from '@/hooks/queries/organization'
import { VoiceInputPermissionContext } from '@/hooks/use-voice-input'

interface ExtensionOrganizationProps {
  context: OrganizationSurfaceContext
  newTab?: { userName: string }
}

export function ExtensionOrganization({ context, newTab }: ExtensionOrganizationProps) {
  const access = useOrganizationSummary(context.organization.id)
  const [selectedChatId, setSelectedChatId] = useQueryState(
    extensionChatParam.key,
    extensionChatParam.parser
  )
  // Defer realtime on an unused tab. Once started, keep the same connection
  // across conversations so resolving a chat ID never remounts the composer.
  const [connected, setConnected] = useState(!newTab || Boolean(selectedChatId))
  if (!connected && selectedChatId) setConnected(true)
  const activeChat = !newTab || Boolean(selectedChatId)
  const history = useOrganizationMothershipChats(context.organization.id, 'active', {
    enabled: activeChat,
  })
  const denied = [access.error, activeChat ? history.error : null].find(
    (error) => isApiClientError(error) && [401, 403, 404].includes(error.status)
  )
  if (isApiClientError(denied) && denied.status === 401) return <ExtensionSessionExpired />
  // The server resolved `context` for this page, so it renders now; the summary read only
  // refreshes it, and a refusal or a summary without chat access shows the notice.
  if (denied || (access.data && !access.data.chatAccess))
    return (
      <ExtensionUnavailable
        scope='organization'
        onRetry={() => {
          void access.refetch()
          if (activeChat) void history.refetch()
        }}
      />
    )
  const refreshedContext = { ...context, ...access.data?.chatAccess }
  return (
    <OrganizationProvider context={refreshedContext} connect={connected}>
      <SettingsLoader />
      <ExtensionOrganizationChat
        context={refreshedContext}
        history={history}
        newTab={newTab}
        selectedChatId={selectedChatId}
        setSelectedChatId={setSelectedChatId}
      />
    </OrganizationProvider>
  )
}

interface ExtensionOrganizationChatProps extends ExtensionOrganizationProps {
  history: ReturnType<typeof useOrganizationMothershipChats>
  selectedChatId: string | null
  setSelectedChatId: (id: string | null) => void
}

function ExtensionOrganizationChat({
  context,
  history,
  newTab,
  selectedChatId,
  setSelectedChatId,
}: ExtensionOrganizationChatProps) {
  const { origins } = useExtensionIdentity()
  const [, setResource] = useQueryState(resourceParam.key, {
    ...resourceParam.parser,
    ...resourceUrlKeys,
  })
  const [captureChatId, setCaptureChatId] = useState(selectedChatId)
  const [initialChatId, setInitialChatId] = useState(selectedChatId)
  const [submittedMode, setSubmittedMode] = useState<ChatRequestMode | null>(null)
  const [composerKey, setComposerKey] = useState(generateId)
  if (captureChatId !== selectedChatId) {
    setCaptureChatId(selectedChatId)
    setInitialChatId(selectedChatId)
    setSubmittedMode(null)
    setComposerKey(generateId())
  }
  const selectChat = (chatId: string | null) => {
    if (chatId === selectedChatId) {
      setInitialChatId(chatId)
      setSubmittedMode(null)
      setComposerKey(generateId())
    }
    void setResource(null)
    void setSelectedChatId(chatId)
  }
  const selectedChat = initialChatId
    ? history.data?.find((chat) => chat.id === initialChatId)
    : undefined
  if (initialChatId && !history.data && history.isPending) return <ExtensionLoading />
  if (initialChatId && !selectedChat)
    return <ExtensionUnavailable scope='chat' onRetry={() => void history.refetch()} />
  const requestMode = initialChatId
    ? selectedChat?.mode
    : (submittedMode ?? (context.canBuild ? 'agent' : 'assistant'))
  if (!requestMode)
    return history.isFetching ? (
      <ExtensionLoading />
    ) : (
      <ExtensionUnavailable scope='chat' onRetry={() => void history.refetch()} />
    )
  if (
    !context.mothershipAvailable ||
    (requestMode === 'assistant' ? !context.searchAccess.memberScoped : !context.canBuild)
  )
    return (
      <ExtensionUnavailable
        scope='chat'
        onBackToChat={canUseOrganizationChats(context) ? () => selectChat(null) : undefined}
      />
    )
  const onChatIdResolved = (chatId: string) => {
    setCaptureChatId(chatId)
    void setSelectedChatId(chatId)
  }
  if (newTab) {
    const routes = organizationRoutes(context.organization.id)
    return (
      <OrganizationConversation
        key={composerKey}
        userName={newTab.userName}
        chatId={initialChatId ?? undefined}
        requestMode={requestMode}
        panelOptions={{
          homeLayout: { origins },
          draftNamespace: 'new-tab',
          onChatIdResolved,
          onNavigateToChat: selectChat,
          onSubmitted: () => setSubmittedMode(requestMode),
          header: (
            <header className='flex h-12 shrink-0 items-center justify-between gap-3 px-4 text-sm'>
              <OverflowText label={context.organization.name} className='flex-1' />
              {selectedChatId && (
                <ChipLink
                  href={
                    requestMode === 'assistant'
                      ? routes.searchChat(selectedChatId)
                      : routes.chat(selectedChatId)
                  }
                  target='_blank'
                  rel='noopener noreferrer'
                >
                  Open chat in Sim
                </ChipLink>
              )}
            </header>
          ),
        }}
      />
    )
  }
  return (
    <ExtensionOrganizationConversation
      key={composerKey}
      context={context}
      history={history}
      scopeKey={composerKey}
      initialChatId={initialChatId ?? undefined}
      selectedChatId={selectedChatId ?? undefined}
      requestMode={requestMode}
      onSelectChat={selectChat}
      onCommitMode={() => setSubmittedMode(requestMode)}
      onChatIdResolved={onChatIdResolved}
    />
  )
}

interface ExtensionOrganizationConversationProps {
  context: OrganizationSurfaceContext
  history: ReturnType<typeof useOrganizationMothershipChats>
  scopeKey: string
  initialChatId?: string
  selectedChatId?: string
  requestMode: ChatRequestMode
  onSelectChat: (chatId: string | null) => void
  onCommitMode: () => void
  onChatIdResolved: (chatId: string) => void
}

function ExtensionOrganizationConversation({
  context,
  history,
  scopeKey,
  initialChatId,
  selectedChatId,
  requestMode,
  onSelectChat,
  onCommitMode,
  onChatIdResolved,
}: ExtensionOrganizationConversationProps) {
  const composer = useExtensionComposer(scopeKey)
  const routes = organizationRoutes(context.organization.id)
  const appHref = selectedChatId
    ? requestMode === 'assistant'
      ? routes.searchChat(selectedChatId)
      : routes.chat(selectedChatId)
    : requestMode === 'assistant'
      ? serializeOrganizationHome(routes.home, { mode: 'assistant' })
      : routes.home
  return (
    <VoiceInputPermissionContext value={composer.openMicrophoneSettings}>
      <OrganizationConversation
        chatId={initialChatId}
        requestMode={requestMode}
        panelOptions={{
          ...composer,
          onSubmitted: () => {
            onCommitMode()
            composer.onSubmitted()
          },
          draftNamespace: 'extension',
          onChatIdResolved,
          onNavigateToChat: onSelectChat,
          header: (
            <>
              <ExtensionHeader
                scopeName={context.organization.name}
                history={history}
                chatId={selectedChatId}
                onSelectChat={onSelectChat}
                appHref={appHref}
              />
              {composer.captureError && (
                <FieldError className='px-3 py-2'>{composer.captureError}</FieldError>
              )}
            </>
          ),
        }}
      />
    </VoiceInputPermissionContext>
  )
}
