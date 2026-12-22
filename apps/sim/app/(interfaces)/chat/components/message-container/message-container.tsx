'use client'

import type { Ref, RefObject } from 'react'
import { Chip } from '@sim/emcn'
import { ArrowDown } from '@sim/emcn/icons'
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
        className='absolute inset-0 touch-pan-y overflow-y-auto overscroll-contain scroll-smooth motion-reduce:scroll-auto'
      >
        <div className='mx-auto max-w-3xl px-3 pt-4 pb-4 md:px-4 md:pt-10 md:pb-20'>
          {messages.length === 0 ? (
            <div className='flex flex-col items-center justify-center py-10'>
              <div className='flex flex-col gap-0.5 text-center'>
                <h3 className='text-lg font-medium tracking-[-0.02em] text-[var(--text-primary)]'>
                  How can I help you today?
                </h3>
                <p className='text-sm text-[var(--text-muted)]'>
                  {chatConfig?.description || 'Ask me anything.'}
                </p>
              </div>
            </div>
          ) : (
            messages.map((message) => <ClientChatMessage key={message.id} message={message} />)
          )}

          {isAwaitingReply && (
            <div className='px-4 py-5'>
              <div className='mx-auto max-w-3xl'>
                <div className='flex'>
                  <div className='max-w-[80%]'>
                    <div className='flex h-6 items-center'>
                      <div className='loading-dot size-3 rounded-full bg-[var(--text-primary)]' />
                    </div>
                  </div>
                </div>
              </div>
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
            aria-label='Scroll to bottom'
            onClick={scrollToBottom}
          />
        </div>
      )}
    </div>
  )
}
