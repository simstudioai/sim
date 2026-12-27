'use client'

import type { Ref, RefObject } from 'react'
import { Chip } from '@sim/emcn'
import { ArrowDown } from '@sim/emcn/icons'
import { WorkingIndicator } from '@/components/chat/working-indicator'
import {
  type ChatMessage,
  ClientChatMessage,
  isMessageVisible,
} from '@/app/(interfaces)/chat/components/message/message'

interface ChatMessageContainerProps {
  messages: ChatMessage[]
  isLoading: boolean
  showScrollButton: boolean
  messagesContainerRef: Ref<HTMLDivElement>
  messagesEndRef: RefObject<HTMLDivElement>
  scrollToBottom: () => void
  chatConfig: {
    description?: string
  } | null
}

export function ChatMessageContainer({
  messages,
  isLoading,
  showScrollButton,
  messagesContainerRef,
  messagesEndRef,
  scrollToBottom,
  chatConfig,
}: ChatMessageContainerProps) {
  const lastMessage = messages.at(-1)
  const isAwaitingReply =
    isLoading || Boolean(lastMessage?.isStreaming && !isMessageVisible(lastMessage))

  return (
    <div className='relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'>
      <div
        ref={messagesContainerRef}
        className='absolute inset-0 touch-pan-y overflow-y-auto overscroll-contain scroll-smooth px-4 motion-reduce:scroll-auto md:px-6'
      >
        <div className='mx-auto w-full max-w-thread pt-4 pb-4 md:pt-10 md:pb-20'>
          {messages.length === 0 ? (
            <p className='pb-6 text-sm text-[var(--text-muted)]'>
              {chatConfig?.description || 'Ask me anything.'}
            </p>
          ) : (
            messages.map((message) => <ClientChatMessage key={message.id} message={message} />)
          )}

          {isAwaitingReply && (
            <div className='pb-6'>
              <WorkingIndicator />
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>
      </div>

      {showScrollButton && (
        <div className='absolute bottom-4 left-1/2 z-20 -translate-x-1/2 md:bottom-16'>
          <Chip
            variant='border-shadow'
            shape='round'
            iconOnly
            leftIcon={ArrowDown}
            aria-label='Jump to latest'
            onClick={scrollToBottom}
          />
        </div>
      )}
    </div>
  )
}
