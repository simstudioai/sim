'use client'

import type { MouseEvent } from 'react'
import { Button } from '@sim/emcn/button'
import { FailureNotice } from '@sim/emcn/status'
import { Conversation } from '@/app/(product)/_components/chat/conversation/conversation'
import { CHAT_PLACEHOLDERS } from '@/app/(product)/_components/chat/conversation/model'
import { LiveChatSurface } from '@/app/(product)/_components/chat/live/live-chat'
import { useViewerId } from '@/app/(product)/_lib/data/chat-restore'
import { useMeetingAsk, useMeetingChatId } from '@/app/(product)/_lib/data/meetings'
import { linkedLine, type Meeting } from '@/app/(product)/_lib/data/meetings-model'
import styles from '@/app/(product)/o/[organizationId]/meetings/_components/meeting-ask/meeting-ask.module.css'

const PLACEHOLDERS = { ...CHAT_PLACEHOLDERS, first: 'Ask about this meeting…' }

interface MeetingAskProps {
  organizationId: string
  meeting: Meeting
  /** Shows the transcript line an answer cites. */
  onLineSelect: (seq: number) => void
  /** An answer is complete. */
  onAnswer?: () => void
  /**
   * Opens Sim's own links in a window of their own, for a frame too small to leave: the floating
   * window keeps its recording in view.
   */
  linksOpenOutside?: boolean
}

interface AskConversationProps extends Omit<MeetingAskProps, 'organizationId'> {
  chatId: string
}

function AskConversation({
  meeting,
  chatId,
  onLineSelect,
  onAnswer,
  linksOpenOutside,
}: AskConversationProps) {
  const ask = useMeetingAsk({ meeting, chatId, onAnswer })

  /**
   * A cited line opens in the transcript beside it, rather than in another tab; any other link to
   * a page of Sim's leaves a frame too small for it.
   */
  const openLink = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest('a') : null
    if (!link?.href) return
    const line = linkedLine(link.href, ask.meetingPath)
    if (line !== null) {
      event.preventDefault()
      event.stopPropagation()
      onLineSelect(line)
      return
    }
    const leaves =
      linksOpenOutside &&
      link.target !== '_blank' &&
      !link.hasAttribute('download') &&
      link.origin === window.location.origin
    if (!leaves) return
    event.preventDefault()
    event.stopPropagation()
    window.open(link.href, '_blank')
  }

  return (
    <div className={styles.ask} onClickCapture={openLink}>
      <LiveChatSurface destination='assistant' linksOpenOutside={linksOpenOutside}>
        <Conversation
          runtime={ask.runtime}
          composer={ask.composer}
          placeholders={PLACEHOLDERS}
          embedded={{
            prompts: ask.catchUp && (
              <Button variant='outline' shape='round' disabled={ask.running} onClick={ask.catchUp}>
                Catch me up
              </Button>
            ),
          }}
        />
      </LiveChatSurface>
    </div>
  )
}

/**
 * The viewer's own chat about a meeting, answered from the meeting and whatever else they may read.
 * Its answers cite transcript lines, which open in the transcript; on a meeting being recorded,
 * Catch me up asks about what was just said.
 */
export function MeetingAsk({
  organizationId,
  meeting,
  onLineSelect,
  onAnswer,
  linksOpenOutside,
}: MeetingAskProps) {
  const viewerId = useViewerId()
  const chat = useMeetingChatId(organizationId, meeting.id)
  if (chat.status === 'error')
    return <FailureNotice message='This chat could not be opened.' onRetry={chat.retry} />
  if (!chat.chatId || !viewerId) return null
  return (
    <AskConversation
      key={`${viewerId}:${chat.chatId}`}
      meeting={meeting}
      chatId={chat.chatId}
      onLineSelect={onLineSelect}
      onAnswer={onAnswer}
      linksOpenOutside={linksOpenOutside}
    />
  )
}
