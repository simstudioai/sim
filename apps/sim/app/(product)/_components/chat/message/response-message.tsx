'use client'

import { type ReactNode, useRef } from 'react'
import { Button } from '@sim/emcn/button'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { AssistantReview } from '@/app/(product)/_components/chat/cards/assistant-review'
import { heldTools, LaneActivity } from '@/app/(product)/_components/chat/message/lane-activity'
import styles from '@/app/(product)/_components/chat/message/message.module.css'
import { MessageSegments } from '@/app/(product)/_components/chat/message/message-segments'
import { ReplyFiles } from '@/app/(product)/_components/chat/message/reply-files'
import { ResponseActions } from '@/app/(product)/_components/chat/message/response-actions'
import { RunSummary } from '@/app/(product)/_components/chat/message/run-summary'
import { ToolCall, ToolInteraction } from '@/app/(product)/_components/chat/message/tool-activity'
import {
  useChatHandlers,
  useChatInteractions,
} from '@/app/(product)/_components/session/chat-runtime'
import type { PlatformPart, PlatformTurn } from '@/app/(product)/_lib/data/models/chat'

type AssistantTurn = Extract<PlatformTurn, { role: 'assistant' }>

interface ResponseMessageProps {
  turn: AssistantTurn
  /** When the message this turn answers was sent, which its run is timed from. */
  startedAt?: number
}

/** What the run header expands: each call, thinking and subagent lane, in the order they ran. */
function activityOf(parts: readonly PlatformPart[]): ReactNode[] {
  return parts.flatMap((part) => {
    if (part.kind === 'lane') return [<LaneActivity key={part.id} lane={part.lane} />]
    if (part.kind !== 'activity') return []
    return [
      part.thinking && (
        <p key={`${part.id}:thinking`} className={styles.thinking}>
          {part.thinking}
        </p>
      ),
      part.progress && (
        <p key={`${part.id}:progress`} className={styles.thinking}>
          {part.progress}
        </p>
      ),
      ...part.tools.map((tool) => <ToolCall key={tool.id} step={tool} />),
    ].filter(Boolean)
  })
}

/** What stays visible under the rule: prose, statuses and every call waiting on a person. */
function ResponsePart({ part }: { part: PlatformPart }) {
  switch (part.kind) {
    case 'prose':
      // Marks the prose that Find in chat searches.
      return (
        <div className={styles.findable} data-chat-find=''>
          {part.paragraphs ? (
            part.paragraphs.map(({ lead, text }) => (
              <p key={text} className={styles.paragraph}>
                {lead && (
                  <>
                    <strong>{lead}</strong>{' '}
                  </>
                )}
                {text}
              </p>
            ))
          ) : (
            <MessageSegments segments={part.segments ?? []} />
          )}
        </div>
      )
    case 'approval':
      return <ToolInteraction tool={part.tool} />
    case 'lane':
      return heldTools(part.lane).map((tool) => <ToolInteraction key={tool.id} tool={tool} />)
    case 'task':
      return <p className={styles.status}>{part.title}</p>
    case 'files':
      return <ReplyFiles files={part.files} />
    case 'stopped':
      return <p className={styles.status}>Stopped by you</p>
    case 'activity':
      return null
  }
}

export function ResponseMessage({ turn, startedAt }: ResponseMessageProps) {
  const { state, parts, copyText, failure, waiting, endsWithInteraction } = turn
  const settled = state === 'complete' || state === 'stopped'
  const { review } = useChatInteractions()
  const { retry } = useChatHandlers()
  const inReview = review?.turnId === turn.id && (review.actions.length > 0 || review.pending)
  const turnRef = useRef<HTMLDivElement>(null)
  const activity = activityOf(parts)
  return (
    <div
      ref={turnRef}
      className={styles.answer}
      role={review ? 'group' : undefined}
      aria-label={review ? 'Conversation turn' : undefined}
      tabIndex={review ? -1 : undefined}
    >
      <div className={styles.lines}>
        {!turn.greeting && (
          <RunSummary
            running={state === 'running'}
            startedAt={startedAt}
            endedAt={turn.sentAt}
            initiallyOpen={parts.some(
              (part) =>
                (part.kind === 'activity' && part.initiallyOpen) ||
                (part.kind === 'lane' && part.lane.running)
            )}
          >
            {activity.length > 0 && activity}
          </RunSummary>
        )}
        {parts.map((part) => (
          <ResponsePart key={part.id} part={part} />
        ))}
        <AssistantReview turnId={turn.id} turn={turnRef} />
        {waiting && (
          <p className={styles.status} role='status'>
            {waiting}
          </p>
        )}
        {state === 'failed' && (
          <>
            {failure && (
              <p className={styles.paragraph} role='status'>
                {failure}
              </p>
            )}
            {retry && (
              <PageOverflow>
                <Button size='sm' iconLeft='I065' onClick={() => retry(turn.id)}>
                  Retry
                </Button>
              </PageOverflow>
            )}
          </>
        )}
      </div>
      {copyText && settled && !endsWithInteraction && !inReview && <ResponseActions turn={turn} />}
    </div>
  )
}
