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
}

interface AskConversationProps extends MeetingAskProps {
  chatId: string
}

function AskConversation({ chatId, onLineSelect, ...props }: AskConversationProps) {
  const ask = useMeetingAsk({ ...props, chatId })

  /** A cited line opens in the transcript beside it, rather than in another tab. */
  const openCitedLine = (event: MouseEvent) => {
    const href = event.target instanceof Element && event.target.closest('a')?.href
    const line = href ? linkedLine(href, ask.meetingPath) : null
    if (line === null) return
    event.preventDefault()
    event.stopPropagation()
    onLineSelect(line)
  }

  return (
    <div className={styles.ask} onClickCapture={openCitedLine}>
      <LiveChatSurface destination='assistant'>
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
export function MeetingAsk(props: MeetingAskProps) {
  const { organizationId, meeting } = props
  const viewerId = useViewerId()
  const chat = useMeetingChatId(organizationId, meeting.id)
  if (chat.status === 'error')
    return <FailureNotice message='This chat could not be opened.' onRetry={chat.retry} />
  if (!chat.chatId || !viewerId) return null
  return <AskConversation key={`${viewerId}:${chat.chatId}`} {...props} chatId={chat.chatId} />
}
