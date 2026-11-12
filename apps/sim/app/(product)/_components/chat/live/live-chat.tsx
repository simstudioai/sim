'use client'

import type { ReactNode } from 'react'
import { useState } from 'react'
import {
  LiveCredentialCard,
  LiveUsageNotice,
} from '@/app/(product)/_components/chat/cards/live-credential-card'
import { LiveTurnReceipts } from '@/app/(product)/_components/chat/cards/live-turn-receipts'
import { Conversation } from '@/app/(product)/_components/chat/conversation/conversation'
import { CHAT_PLACEHOLDERS } from '@/app/(product)/_components/chat/conversation/model'
import {
  type ChatCards,
  ChatCardsProvider,
} from '@/app/(product)/_components/chat/message/message-segments'
import { ResourcePanels } from '@/app/(product)/_components/chat/panel/resource-panels'
import { GetStarted } from '@/app/(product)/_components/get-started/get-started'
import { LiveSearchTab } from '@/app/(product)/_components/search/live-search-tab'
import { SearchTabProvider } from '@/app/(product)/_components/search/search-results-host'
import { type OpenedChat, useLiveChatRuntime } from '@/app/(product)/_lib/data/chat'
import { useLiveComposer } from '@/app/(product)/_lib/data/chat-composer'
import { usePanelResources } from '@/app/(product)/_lib/data/chat-panel'
import { useChatMountable, useViewerId } from '@/app/(product)/_lib/data/chat-restore'
import { useAssistantGetStarted } from '@/app/(product)/_lib/data/home'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import type { SummaryRequest } from '@/app/(product)/_lib/data/search-summary'

const CARDS: ChatCards = {
  Credential: LiveCredentialCard,
  Usage: LiveUsageNotice,
  TurnReceipts: LiveTurnReceipts,
}

const PLACEHOLDERS = {
  agent: CHAT_PLACEHOLDERS,
  assistant: { ...CHAT_PLACEHOLDERS, first: 'Ask about your company’s knowledge…' },
}

/** Mounted only while the Assistant landing is in view, so its reads wait for it. */
function AssistantGetStarted() {
  const steps = useAssistantGetStarted()
  return steps.length > 0 && <GetStarted steps={steps} />
}

interface LiveChatProps {
  /** The chat its route's gate opened; absent for a new conversation. */
  chat?: OpenedChat
  destination: 'agent' | 'assistant'
  /** A surface's own controls in place of the chat title. */
  header?: ReactNode
  chatPath?: (chatId: string) => string
  /** For an Assistant chat under Search: which view the reader has chosen. */
  searchView?: 'search' | 'assistant'
  summaryRequest?: SummaryRequest
  onSummaryConsumed?: (id: string) => void
}

function LiveConversation({
  chat: opened,
  destination,
  header,
  chatPath,
  searchView,
  summaryRequest,
  onSummaryConsumed,
}: LiveChatProps) {
  const [planning, setPlanning] = useState(false)
  const chatId = opened?.id
  const requestMode = destination === 'agent' && !chatId && planning ? 'plan' : destination
  const { runtime, chat, panel, controller } = useLiveChatRuntime({
    opened,
    requestMode,
    chatPath,
    searchView,
    summaryRequest,
    onSummaryConsumed,
  })
  const composer = useLiveComposer({
    draftKey:
      chat.resolvedChatId ?? chatId ?? (destination === 'assistant' ? 'search-assistant' : 'home'),
    requestMode,
    chatId: chat.resolvedChatId,
    onPlanChange: destination === 'agent' ? setPlanning : undefined,
  })
  const resources = usePanelResources({
    chat,
    chatWorkspaceId: opened?.workspaceId,
    turns: runtime.turns,
    panel,
    controller,
  })
  const { organization } = useOrganization()
  const hasChat = Boolean(chat.resolvedChatId ?? chatId) || runtime.turns.length > 0
  return (
    <ChatCardsProvider value={CARDS}>
      <SearchTabProvider value={LiveSearchTab}>
        <ResourcePanels panel={resources} alwaysOpenable={destination === 'agent' && hasChat}>
          <Conversation
            runtime={runtime}
            composer={composer}
            placeholders={PLACEHOLDERS[destination]}
            header={header}
            landing={
              destination === 'assistant' && (
                <>
                  <h1 data-type='T076'>Ask {organization.name}</h1>
                  {!hasChat && searchView !== 'search' && <AssistantGetStarted />}
                </>
              )
            }
          />
        </ResourcePanels>
      </SearchTabProvider>
    </ChatCardsProvider>
  )
}

/**
 * The live conversation surface. It mounts in the browser only, after hydration, then remounts per
 * viewer, organization, chat and mode, which is how the hook starts each chat clean.
 */
export function LiveChat({
  chat,
  destination,
  header,
  chatPath,
  searchView,
  summaryRequest,
  onSummaryConsumed,
}: LiveChatProps) {
  const { organization } = useOrganization()
  const userId = useViewerId()
  const chatId = chat?.id
  const mountable = useChatMountable(chatId, destination)
  if (!mountable || !userId) return null
  return (
    <LiveConversation
      key={`${userId}:${organization.id}:${chatId ?? 'new'}:${destination}`}
      chat={chat}
      destination={destination}
      header={header}
      chatPath={chatPath}
      searchView={searchView}
      summaryRequest={summaryRequest}
      onSummaryConsumed={onSummaryConsumed}
    />
  )
}
