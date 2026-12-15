'use client'

import { memo, type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { FailureNotice } from '@sim/emcn/status'
import { FindBar } from '@/components/find-bar/find-bar'
import { ChatFrame } from '@/app/(product)/_components/chat/conversation/chat-frame'
import styles from '@/app/(product)/_components/chat/conversation/conversation.module.css'
import { useChatFind } from '@/app/(product)/_components/chat/find/use-chat-find'
import { ResponseMessage } from '@/app/(product)/_components/chat/message/response-message'
import { UserMessage } from '@/app/(product)/_components/chat/message/user-message'
import { ChatNavigationProvider } from '@/app/(product)/_components/chat/navigation/navigation'
import { MessageComposer } from '@/app/(product)/_components/composer/message-composer'
import { ChatRuntimeProvider } from '@/app/(product)/_components/session/chat-runtime'
import type { ChatRuntime, PlatformTurn } from '@/app/(product)/_lib/data/models/chat'
import type { ComposerController } from '@/app/(product)/_lib/data/models/composer'

interface TurnProps {
  turn: PlatformTurn
  /** When the turn before it was sent or finished, which an answer's run is timed from. */
  startedAt?: number
}

/** A settled turn keeps its identity, so only the streaming one renders per chunk. */
const Turn = memo(function Turn({ turn, startedAt }: TurnProps) {
  if (turn.role === 'user') return <UserMessage turn={turn} />
  if (turn.role === 'automated')
    return (
      <p className={styles.automated}>
        <strong>{turn.label}</strong> {turn.summary}
      </p>
    )
  return <ResponseMessage turn={turn} startedAt={startedAt} />
})

/** One exchange per article: a person's message and what answered it. */
function groupExchanges(turns: readonly PlatformTurn[]): PlatformTurn[][] {
  const exchanges: PlatformTurn[][] = []
  for (const turn of turns) {
    const current = exchanges.at(-1)
    if (current && turn.role === 'assistant') current.push(turn)
    else exchanges.push([turn])
  }
  return exchanges
}

/** Scrolling up by more than this stops following the stream. */
const FOLLOW_SLACK = 32

interface ConversationProps {
  runtime: ChatRuntime
  composer: ComposerController
  placeholders: { first: string; followUp: string; running: string }
  /** Quick asks above the composer, such as a meeting's Catch me up. */
  prompts?: ReactNode
}

export function Conversation({ runtime, composer, placeholders, prompts }: ConversationProps) {
  const viewport = useRef<HTMLDivElement>(null)
  const reading = useScrollEdges('vertical', { viewport, tabStop: true })
  const [earlier, setEarlier] = useState(false)
  const { title, turns, status, chatId, embedded } = runtime
  const running = status === 'sending' || status === 'reconnecting'
  const last = turns.at(-1)
  const thread = useRef<HTMLDivElement>(null)
  const find = useChatFind({ chatId, threadRef: thread, viewportRef: viewport })
  // A new turn always comes into view, and scrolling back up is what stops it following.
  useLayoutEffect(() => {
    setEarlier(false)
    const el = viewport.current
    if (el) el.scrollTop = el.scrollHeight
  }, [chatId, last?.id])
  // A stream grows the last turn without changing its id, so follow the thread's size; find holds it still.
  useLayoutEffect(() => {
    const el = viewport.current
    if (earlier || find.isOpen || !el || !thread.current) return
    const observer = new ResizeObserver(() => {
      el.scrollTop = el.scrollHeight
    })
    observer.observe(thread.current)
    return () => observer.disconnect()
  }, [earlier, find.isOpen])
  return (
    <ChatRuntimeProvider runtime={runtime}>
      <ChatNavigationProvider opensOutside={embedded?.opensOutside ?? false}>
        <ChatFrame
          title={embedded ? undefined : title}
          prompts={prompts}
          containerRef={find.containerRef}
          onKeyDown={find.onKeyDown}
          readingRef={reading}
          onReadingScroll={(event) => {
            const el = event.currentTarget
            setEarlier(el.scrollHeight - el.clientHeight - el.scrollTop > FOLLOW_SLACK)
          }}
          threadRef={thread}
          overlay={
            find.isOpen && (
              <div className={styles.find}>
                <FindBar
                  label='Find in chat'
                  query={find.query}
                  onQueryChange={find.onQueryChange}
                  inputRef={find.inputRef}
                  results={find.results}
                  canStep={find.canStep}
                  onStep={find.step}
                  onClose={find.close}
                />
              </div>
            )
          }
          dockOverlay={
            earlier && (
              <div className={styles.jump}>
                <Button
                  variant='outline'
                  iconLeft='I102'
                  label='Jump to latest'
                  onClick={() => viewport.current?.scrollTo({ top: viewport.current.scrollHeight })}
                />
              </div>
            )
          }
          composer={
            <MessageComposer
              composer={composer}
              placeholder={
                running
                  ? placeholders.running
                  : turns.length
                    ? placeholders.followUp
                    : placeholders.first
              }
              onSubmit={runtime.send}
              onStop={running ? runtime.stop : undefined}
              history={turns.flatMap((turn) =>
                turn.role === 'user' && (turn.prompt.text || turn.prompt.attachments.length)
                  ? [{ id: turn.id, draft: turn.prompt }]
                  : []
              )}
            />
          }
        >
          {runtime.loadFailed && (
            <FailureNotice
              message='This conversation could not load.'
              onRetry={() => window.location.reload()}
            />
          )}
          {groupExchanges(turns).map((exchange) => (
            <article key={exchange[0].id} className={styles.turn}>
              {exchange.map((turn, index) => {
                const previous = exchange[index - 1]
                return (
                  <Turn
                    key={turn.id}
                    turn={turn}
                    startedAt={
                      previous && previous.role !== 'automated' ? previous.sentAt : undefined
                    }
                  />
                )
              })}
            </article>
          ))}
        </ChatFrame>
      </ChatNavigationProvider>
    </ChatRuntimeProvider>
  )
}
