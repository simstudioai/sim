'use client'

import { type ReactNode, useState } from 'react'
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
import { ChatNavigationProvider } from '@/app/(product)/_components/chat/navigation/navigation'
import { ResourcePanels } from '@/app/(product)/_components/chat/panel/resource-panels'
import { type OpenedChat, useLiveChatRuntime } from '@/app/(product)/_lib/data/chat'
import { useLiveComposer } from '@/app/(product)/_lib/data/chat-composer'
import { usePanelResources } from '@/app/(product)/_lib/data/chat-panel'
import { useChatMountable, useViewerId } from '@/app/(product)/_lib/data/chat-restore'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { SourceOpenSurfaceProvider } from '@/app/(product)/_lib/data/source-links'

const CARDS: ChatCards = {
  Credential: LiveCredentialCard,
  Usage: LiveUsageNotice,
  TurnReceipts: LiveTurnReceipts,
}

const PLACEHOLDERS = {
  agent: CHAT_PLACEHOLDERS,
  assistant: { ...CHAT_PLACEHOLDERS, first: 'Ask about your company’s knowledge…' },
}

interface LiveChatSurfaceProps {
  destination: 'agent' | 'assistant'
  /** Its links and cards open Sim's pages outside the frame, which must keep its own view. */
  linksOpenOutside?: boolean
  children: ReactNode
}

/**
 * What a live conversation's messages read around them: where their sources count as opened from,
 * and the live credential, usage and receipt cards. The chat page and a chat a page embeds share it.
 */
export function LiveChatSurface({
  destination,
  linksOpenOutside = false,
  children,
}: LiveChatSurfaceProps) {
  return (
    <SourceOpenSurfaceProvider surface={destination}>
      <ChatNavigationProvider opensOutside={linksOpenOutside}>
        <ChatCardsProvider value={CARDS}>{children}</ChatCardsProvider>
      </ChatNavigationProvider>
    </SourceOpenSurfaceProvider>
  )
}

interface LiveChatProps {
  /** The chat its route's gate opened; absent for a new conversation. */
  chat?: OpenedChat
  destination: 'agent' | 'assistant'
}

function LiveConversation({ chat: opened, destination }: LiveChatProps) {
  const [planning, setPlanning] = useState(false)
  const chatId = opened?.id
  const requestMode = destination === 'agent' && !chatId && planning ? 'plan' : destination
  const { runtime, chat, panel, controller } = useLiveChatRuntime({ opened, requestMode })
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
  const hasChat = Boolean(chat.resolvedChatId ?? chatId) || runtime.turns.length > 0
  return (
    <LiveChatSurface destination={destination}>
      <ResourcePanels panel={resources} alwaysOpenable={destination === 'agent' && hasChat}>
        <Conversation
          runtime={runtime}
          composer={composer}
          placeholders={PLACEHOLDERS[destination]}
        />
      </ResourcePanels>
    </LiveChatSurface>
  )
}

/**
 * The live conversation surface. It mounts in the browser only, after hydration, then remounts per
 * viewer, organization, chat and mode, which is how the hook starts each chat clean.
 */
export function LiveChat({ chat, destination }: LiveChatProps) {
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
    />
  )
}
