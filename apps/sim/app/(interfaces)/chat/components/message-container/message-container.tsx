'use client'

import { useCallback, useLayoutEffect, useRef } from 'react'
import {
  cn,
  overflowFadeSizeClass,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'
import { TurnStatus } from '@/components/chat/turn-status'
import { WorkingIndicator } from '@/components/chat/working-indicator'
import {
  type ChatMessage,
  ClientChatMessage,
  isMessageVisible,
} from '@/app/(interfaces)/chat/components/message/message'
import { JumpToLatest } from '@/app/workspace/[workspaceId]/home/components/mothership-chat/components'
import { useAutoScroll } from '@/hooks/use-auto-scroll'

interface ChatMessageContainerProps {
  messages: ChatMessage[]
  /** A sent message is not answered yet, or its reply is still arriving. */
  isReplying: boolean
  /** The request is out but no reply has started. */
  isLoading: boolean
  /** The chat's title, which the status region names as the one replying. */
  name: string
  description?: string
}

/**
 * The public chat's transcript. It follows a reply as it streams until the visitor scrolls away,
 * and a sent message brings the latest back into view, as the in-app chat does.
 */
export function ChatMessageContainer({
  messages,
  isReplying,
  isLoading,
  name,
  description,
}: ChatMessageContainerProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(scrollRef, { contentRef })
  const { ref: autoScrollRef, follow, isAtLatest } = useAutoScroll(isReplying)
  const setScroller = useCallback(
    (element: HTMLDivElement | null) => {
      scrollRef.current = element
      autoScrollRef(element)
    },
    [autoScrollRef]
  )

  const lastMessage = messages.at(-1)
  const isAwaitingReply =
    isLoading || Boolean(lastMessage?.isStreaming && !isMessageVisible(lastMessage))

  /**
   * Sending is the intent to watch the reply, so the visitor's own message lands the view at the
   * bottom before following starts; from a scrolled-up position the reply would stream out of view.
   */
  const lastUserMessageId = messages.filter((message) => message.type === 'user').at(-1)?.id
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!lastUserMessageId || !scroller) return
    scroller.scrollTop = scroller.scrollHeight
  }, [lastUserMessageId])

  /** The button goes once it is pressed, so focus from the keyboard moves on to the transcript. */
  const jumpToLatest = (fromKeyboard: boolean) => {
    const scroller = scrollRef.current
    if (!scroller) return
    scroller.scrollTop = scroller.scrollHeight
    follow()
    if (fromKeyboard) scroller.focus()
  }

  return (
    <>
      <TurnStatus
        isResponding={isReplying}
        lastMessageId={lastMessage?.id}
        outcome={turnOutcome(lastMessage, name)}
        awaiting={null}
        name={name}
      />
      <div
        ref={setScroller}
        tabIndex={-1}
        className={cn(
          'min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain px-4 outline-none [overflow-anchor:none] md:px-6',
          scrollFadeClass,
          overflowFadeSizeClass
        )}
        {...scrollFadeAttributes(edges)}
      >
        <div ref={contentRef} className='mx-auto w-full max-w-thread pt-4 pb-4 md:pt-10'>
          {messages.length === 0 ? (
            <p className='pb-6 text-sm text-[var(--text-muted)]'>
              {description || 'Ask me anything.'}
            </p>
          ) : (
            messages.map((message) => <ClientChatMessage key={message.id} message={message} />)
          )}

          {isAwaitingReply && (
            <div className='pb-6'>
              <WorkingIndicator />
            </div>
          )}
        </div>
      </div>
      <JumpToLatest
        chatId={undefined}
        scrollElementRef={scrollRef}
        contentRef={contentRef}
        enabled={messages.length > 0}
        isAtLatest={isAtLatest}
        onJump={jumpToLatest}
      />
    </>
  )
}

/** What the status region says as a reply ends: its notice, or that it replied. */
function turnOutcome(message: ChatMessage | undefined, name: string): string {
  if (message?.type !== 'assistant') return ''
  if (message.notice) return message.notice.text
  return isMessageVisible(message) ? `${name} replied` : ''
}
