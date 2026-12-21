'use client'

import { type MouseEvent, useEffect, useRef, useState } from 'react'
import { Button, Chip, cn, ComposerActionButton } from '@sim/emcn'
import { ArrowUp, StopFilled, X } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { useSession } from '@/lib/auth/client'
import { getMeetingRecorder } from '@/lib/desktop/meetings'
import { organizationRoutes } from '@/lib/navigation/paths'
import { SearchInputBar } from '@/app/o/[organizationId]/components/search-input-bar'
import { linkedLine } from '@/app/o/[organizationId]/meetings/[meetingId]/line-link'
import { serializeMeetingView } from '@/app/o/[organizationId]/meetings/[meetingId]/search-params'
import { LoadingStatus } from '@/app/o/[organizationId]/people/loading-status'
import { ResourceLoadError } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import { SourceOpenSurfaceProvider } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import { SearchIntegrationConnection } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags/search-integration-connection'
import { MothershipChat } from '@/app/workspace/[workspaceId]/home/components/mothership-chat'
import {
  getMothershipUseChatOptions,
  useChat,
} from '@/app/workspace/[workspaceId]/home/hooks/use-chat'
import { useChatErrorToast } from '@/app/workspace/[workspaceId]/home/hooks/use-chat-error-toast'
import { useMeetingChat } from '@/hooks/queries/meeting-chat'
import { isRecording } from '@/hooks/queries/meetings'

const CATCH_ME_UP = 'Catch me up on the last 2 minutes.'

interface AskComposerProps {
  question: string
  onQuestionChange: (question: string) => void
  onAsk: (question: string) => void
  /** Held while what is being said right now is stored, for the question to be about it too. */
  asking: boolean
  answering: boolean
  onStop: () => void
  /** Whether there is a meeting going on to catch up with. */
  live: boolean
}

function AskComposer({
  question,
  onQuestionChange,
  onAsk,
  asking,
  answering,
  onStop,
  live,
}: AskComposerProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const canAsk = question.trim() !== '' && !asking
  return (
    <div className='flex flex-col items-start gap-2'>
      {live && (
        <Chip
          variant='outline'
          shape='round'
          disabled={asking || answering}
          onClick={() => onAsk(CATCH_ME_UP)}
        >
          Catch me up
        </Chip>
      )}
      <SearchInputBar
        inputRef={inputRef}
        value={question}
        onChange={onQuestionChange}
        onSubmit={() => onAsk(question)}
        placeholder='Ask anything'
        aria-label='Ask about this meeting'
        leadingControls={<></>}
        submitControl={
          answering ? (
            <ComposerActionButton type='button' aria-label='Stop answering' active onClick={onStop}>
              <StopFilled className='block size-[14px] fill-white dark:fill-black' />
            </ComposerActionButton>
          ) : (
            <ComposerActionButton
              type='button'
              aria-label='Ask'
              active={canAsk}
              disabled={!canAsk}
              onClick={() => onAsk(question)}
            >
              <ArrowUp className='block size-[16px] text-white dark:text-black' />
            </ComposerActionButton>
          )
        }
      />
    </div>
  )
}

interface AskProps {
  organizationId: string
  meeting: Meeting
  /** Shows the transcript line an answer cites. */
  onLineSelect: (seq: number) => void
  /** An answer is complete. */
  onAnswer?: () => void
}

interface AskChatProps extends AskProps {
  chatId: string
}

function AskChat({ organizationId, meeting, chatId, onLineSelect, onAnswer }: AskChatProps) {
  const { data: session } = useSession()
  const activeResourceState = useState<string | null>(null)
  const meetingHref = organizationRoutes(organizationId).meeting(meeting.id)
  const chat = useChat({ organizationId }, chatId, {
    ...getMothershipUseChatOptions({
      requestMode: 'assistant',
      activeResourceState,
      notificationRoute: serializeMeetingView(meetingHref, { panel: 'ask' }),
    }),
    projectsDesktopTabs: false,
    onChatIdResolved: noop,
  })
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const lastQuestion = useRef('')
  const live = isRecording(meeting.status)
  const answering = chat.isSending || chat.isReconnecting

  const ask = async (text: string) => {
    const message = text.trim()
    if (!message || asking) return
    if (text === question) setQuestion('')
    if (live) {
      setAsking(true)
      await getMeetingRecorder()?.flush().catch(noop)
      setAsking(false)
    }
    lastQuestion.current = message
    void chat.sendMessage(message, undefined, undefined, {
      requestMode: 'assistant',
      assistantSearchLevel: 'fast',
    })
  }

  const { error, messages, messageQueue } = chat
  useChatErrorToast(error)

  /** A question Sim refuses to take is nowhere in the chat, so it goes back to be asked again. */
  useEffect(() => {
    const refused = lastQuestion.current
    if (!error || answering || !refused) return
    if ([...messages, ...messageQueue].some(({ content }) => content === refused)) return
    lastQuestion.current = ''
    setQuestion((current) => current || refused)
  }, [error, answering, messages, messageQueue])

  const onAnswerRef = useRef(onAnswer)
  onAnswerRef.current = onAnswer
  const wasAnswering = useRef(false)
  useEffect(() => {
    if (wasAnswering.current && !answering) onAnswerRef.current?.()
    wasAnswering.current = answering
  }, [answering])

  /** A cited line opens in the transcript beside it, rather than in another tab. */
  const openCitedLine = (event: MouseEvent) => {
    const href = event.target instanceof Element && event.target.closest('a')?.href
    const line = href ? linkedLine(href, meetingHref) : null
    if (line === null) return
    event.preventDefault()
    event.stopPropagation()
    onLineSelect(line)
  }

  return (
    <div className='flex min-h-0 flex-1 flex-col' onClickCapture={openCitedLine}>
      <MothershipChat
        layout='copilot-view'
        copyOnly
        SearchConnectionComponent={SearchIntegrationConnection}
        messages={messages}
        isSending={chat.isSending}
        isReconnecting={chat.isReconnecting}
        isLoading={messages.length === 0 && chat.isChatHistoryPending}
        onRetryLoad={chat.retryChatHistory}
        onSubmit={(text) => void ask(text)}
        onStopGeneration={() => void chat.stopGeneration()}
        messageQueue={messageQueue}
        editingQueuedId={chat.editingQueuedId}
        dispatchingHeadId={chat.dispatchingHeadId}
        onRemoveQueuedMessage={(id) => {
          lastQuestion.current = ''
          chat.removeFromQueue(id)
        }}
        onSendQueuedMessage={chat.sendNow}
        onEditQueuedMessage={(id) => {
          const queued = chat.editQueuedMessage(id)
          if (queued) setQuestion(queued.content)
          return queued
        }}
        onCancelQueueEdit={chat.cancelQueueEdit}
        userId={session?.user?.id}
        chatId={chatId}
        composer={
          <AskComposer
            question={question}
            onQuestionChange={setQuestion}
            onAsk={(text) => void ask(text)}
            asking={asking}
            answering={answering}
            onStop={() => void chat.stopGeneration()}
            live={live}
          />
        }
      />
    </div>
  )
}

/** The reader's own chat about a meeting, answered from the meeting and what else they may read. */
export function Ask(props: AskProps) {
  const { organizationId, meeting } = props
  const chat = useMeetingChat(organizationId, meeting.id)
  if (chat.isPending) return <LoadingStatus>Loading chat…</LoadingStatus>
  if (chat.isError)
    return <ResourceLoadError message={chat.error.message} onRetry={() => void chat.refetch()} />
  return (
    <SourceOpenSurfaceProvider surface='assistant'>
      <AskChat key={chat.data} {...props} chatId={chat.data} />
    </SourceOpenSurfaceProvider>
  )
}

interface AskPanelProps extends AskProps {
  /** Where the panel shows, and how wide. */
  className?: string
  onClose: () => void
}

export function AskPanel({ className, onClose, ...props }: AskPanelProps) {
  return (
    <aside
      aria-label='Ask'
      className={cn(
        'flex min-h-0 w-[400px] shrink-0 flex-col border-[var(--border)] @max-3xl:w-full @3xl:border-l',
        className
      )}
    >
      <div className='flex h-[44px] shrink-0 items-center gap-1 px-4'>
        <h2 className='min-w-0 flex-1 text-sm text-[var(--text-body)]'>Ask</h2>
        <Button variant='quiet' size='icon' aria-label='Close Ask' onClick={onClose}>
          <X className='size-[14px]' />
        </Button>
      </div>
      <Ask {...props} />
    </aside>
  )
}
