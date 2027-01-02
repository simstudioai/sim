'use client'

import type { ComponentType, RefObject } from 'react'
import {
  memo,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  Chip,
  ChipLink,
  type ClipboardContent,
  cn,
  CopyButton,
  focusRingOutsetClass,
  overflowFadeSizeClass,
  prefersReducedMotion,
  scrollFadeAttributes,
  scrollFadeClass,
  Tooltip,
  useScrollEdges,
} from '@sim/emcn'
import { Calendar, Clock, Plus, TextQuote } from '@sim/emcn/icons'
import { useQueryClient } from '@tanstack/react-query'
import { defaultRangeExtractor, type Range, useVirtualizer } from '@tanstack/react-virtual'
import { useParams } from 'next/navigation'
import {
  AssistantActionReviewMessage,
  useHasAssistantActionReview,
} from '@/components/assistant-actions'
import {
  type ChatMessageAttachment,
  ChatMessageAttachments,
} from '@/components/chat/chat-message-attachments'
import { JumpToLatest } from '@/components/chat/jump-to-latest'
import { THREAD_USER_BUBBLE_CLASS } from '@/components/chat/thread-classes'
import { TurnStatus } from '@/components/chat/turn-status'
import { EmptyState } from '@/components/empty-state/empty-state'
import { ResourceLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { SMOOTH_CHASE_RATE } from '@/lib/core/utils/smooth-bottom-chase'
import { parseAutomatedTurn } from '@/lib/mothership/chat/automated-turn'
import { isChatContext } from '@/lib/mothership/chat/context'
import { isLiveAssistantMessageId } from '@/lib/mothership/chat/live-message-id'
import type { TurnOrigin } from '@/lib/mothership/generated/protocol'
import { FindBar } from '@/app/workspace/[workspaceId]/components/find-bar'
import { MessageActions } from '@/app/workspace/[workspaceId]/components/message-actions'
import { ChatSurfaceProvider } from '@/app/workspace/[workspaceId]/home/components/chat-surface-context'
import { ComposerScrollArea } from '@/app/workspace/[workspaceId]/home/components/composer-scroll-area'
import {
  assistantMessageHasRenderableContent,
  getOrchestratorMessageText,
  MessageContent,
  type MessagePhase,
} from '@/app/workspace/[workspaceId]/home/components/message-content'
import { parseQuestionAnswerMessage } from '@/app/workspace/[workspaceId]/home/components/message-content/components/question'
import {
  type CredentialSubmissionPayload,
  credentialTagHasVisibleCard,
  parseCredentialSubmissionProgress,
  parseLastCredentialTag,
  parseLastQuestionTag,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'
import type { SearchIntegrationConnectionProps } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags/search-integration-connection'
import { watchLabel } from '@/app/workspace/[workspaceId]/home/components/message-content/components/watch-activity/watch-activity'
import {
  prepareCopyableMarkdown,
  toCopyableMarkdown,
} from '@/app/workspace/[workspaceId]/home/components/mothership-chat/copyable-markdown'
import { quoteSourceAttributes } from '@/app/workspace/[workspaceId]/home/components/mothership-chat/quote-selection'
import { nextSizerFloor } from '@/app/workspace/[workspaceId]/home/components/mothership-chat/sizer-floor'
import {
  awaitingAnnouncement,
  turnOutcome,
} from '@/app/workspace/[workspaceId]/home/components/mothership-chat/turn-announcements'
import { turnRows } from '@/app/workspace/[workspaceId]/home/components/mothership-chat/turn-rows'
import { useChatFind } from '@/app/workspace/[workspaceId]/home/components/mothership-chat/use-chat-find'
import { useQuoteSelection } from '@/app/workspace/[workspaceId]/home/components/mothership-chat/use-quote-selection'
import { QueuedMessages } from '@/app/workspace/[workspaceId]/home/components/queued-messages'
import {
  UserInput,
  type UserInputHandle,
} from '@/app/workspace/[workspaceId]/home/components/user-input'
import { UserMessageContent } from '@/app/workspace/[workspaceId]/home/components/user-message-content'
import { retryOlderMothershipChatMessages } from '@/app/workspace/[workspaceId]/home/hooks/use-mothership-chat-older-messages'
import { useResourceNameRevision } from '@/app/workspace/[workspaceId]/home/hooks/use-tool-resource-titles'
import {
  fetchWorkspaceResourceRef,
  readCachedWorkspaceResourceRef,
} from '@/app/workspace/[workspaceId]/home/resolve-resource-ref'
import type {
  ChatMessage,
  ChatMessageContext,
  ContentBlock,
  FileAttachmentForApi,
  MothershipResource,
  QueuedMessage,
  WorkspaceResourceRef,
} from '@/app/workspace/[workspaceId]/home/types'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { useCustomBlockOverlayVersion } from '@/blocks/custom/client-overlay'
import { useOlderMessagesStatus } from '@/hooks/queries/mothership-chats'
import { COMPOSER_PROMPT_PLACEHOLDER } from '@/hooks/use-animated-placeholder'
import { useAutoScroll } from '@/hooks/use-auto-scroll'
import type { ChatContext } from '@/stores/panel'
import { shouldShowAssistantMessageActions } from './message-actions-visibility'

interface MothershipChatProps {
  SearchConnectionComponent?: ComponentType<SearchIntegrationConnectionProps>
  workspaceId?: string
  composer?: ReactNode
  composerAttachments?: ReactNode
  composerResourceActions?: ReactNode
  composerToolbarActions?: ReactNode
  messages: ChatMessage[]
  isSending: boolean
  /** Set when the transcript failed to load, which shows a retry in place of messages and composer. */
  onRetryLoad?: () => void
  isRetryingLoad?: boolean
  /**
   * Set when the chat was deleted or the viewer lost access, which shows that in place of messages
   * and composer, with a New chat action: a link, or `onNewChat` on a surface without routes.
   */
  chatUnavailable?: { newChatHref: string } | { onNewChat: () => void }
  isLoading?: boolean
  /** Returning false synchronously preserves the composer draft. */
  onComposerSubmit?: MothershipChatProps['onSubmit']
  onSubmit: (
    text: string,
    fileAttachments?: FileAttachmentForApi[],
    contexts?: ChatContext[]
  ) => unknown
  onStopGeneration: () => void
  messageQueue: QueuedMessage[]
  editingQueuedId: string | null
  dispatchingHeadId: string | null
  onRemoveQueuedMessage: (id: string) => void
  onSendQueuedMessage: (id?: string) => Promise<void>
  onEditQueuedMessage: (id: string) => QueuedMessage | undefined
  onCancelQueueEdit: () => void
  userId?: string
  chatId?: string
  /** Replies can only be copied, for a chat whose text must not be kept or moved elsewhere. */
  copyOnly?: boolean
  onContextAdd?: (context: ChatContext) => void
  /**
   * Receives the input's context list AFTER the removal, so the owner can tell
   * whether another chip still references the removed chip's resource. Matches
   * `ChatSurfaceContextValue`, which this forwards to.
   */
  onContextRemove?: (context: ChatContext, remaining: ChatContext[]) => void
  onViewSources?: (messageId: string, requestId?: string) => void
  onNavigateToChat?: (chatId: string) => void
  onWorkspaceResourceSelect?: (resource: WorkspaceResourceRef) => void
  /** Shows a resource in this chat's resource panel, when it has one. */
  onShowResource?: (resource: MothershipResource) => void
  draftScopeKey?: string
  /** Keeps the live composer mounted when a pending conversation receives its durable ID. */
  composerKey?: string
  fileDropTarget?: RefObject<HTMLElement | null>
  layout?: 'mothership-view' | 'copilot-view'
  /**
   * A `copilot-view` thread and composer's side inset, matching the header above them: `md` (12px)
   * under a `DetailsPanelHeader`, `sm` (8px) under the workflow panel's section band.
   */
  gutter?: keyof typeof COPILOT_GUTTER_CLASS
  reserveResourceHeader?: boolean
  initialScrollBlocked?: boolean
  /**
   * False while the chat is kept mounted but hidden (`display: none`): Home keeps the other mode's
   * conversation, and the resource panel covers the chat where there is no room beside it. Rows
   * then keep their last measured heights instead of measuring 0, so showing the chat again does
   * not jump.
   */
  active?: boolean
  animateInput?: boolean
  onInputAnimationEnd?: () => void
  className?: string
}

/**
 * Per-role row-height estimates seed the virtualizer before each row is measured.
 * They only size the scrollbar for not-yet-rendered rows — every visible row is
 * measured precisely via `measureElement` — so approximate values suffice. Split
 * by role because user bubbles are short and assistant turns are tall; a single
 * blended number would over/under-shoot both and drift the scrollbar more.
 */
const ROW_HEIGHT_ESTIMATE = {
  'mothership-view': { user: 72, assistant: 280 },
  'copilot-view': { user: 48, assistant: 180 },
} as const

/**
 * Rows render farther beyond the viewport edges than the default so fast scroll
 * and the streaming tail stay painted without a blank flash before measurement.
 */
const OVERSCAN = 6

/**
 * How close to the bottom (px) the transcript must be to count as pinned for
 * re-pinning across container resizes and older messages loading in above.
 * Covers the fractional sub-pixel gap a DPR-scaled `scrollTop` can leave,
 * without capturing a user who deliberately scrolled up.
 */
const PIN_THRESHOLD = 2
/**
 * Initial-scroll sentinel. Distinct from every real `chatId` value — including
 * `undefined` (a not-yet-persisted chat) — so the first scroll-to-bottom fires
 * even before a chat has an id, instead of treating `undefined` as "already
 * scrolled this chat".
 */
const UNSCROLLED = Symbol('unscrolled')

const LAYOUT_STYLES = {
  'mothership-view': {
    scrollContainer:
      'mt-[var(--workspace-content-title-bar-inset)] min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 md:px-6 [overflow-anchor:none] [scrollbar-gutter:stable]',
    sizer: 'relative mx-auto w-full max-w-thread',
    rowGap: 'pb-6',
    userRow: 'group/user flex flex-col items-end gap-2',
    attachmentWidth: 'max-w-message',
    userBubble: THREAD_USER_BUBBLE_CLASS,
    assistantRow: 'group/msg',
    footer:
      '[scrollbar-gutter:stable] px-4 pb-[max(12px,env(safe-area-inset-bottom))] max-md:[@media(max-height:500px)]:pb-[max(8px,env(safe-area-inset-bottom))] md:px-6 md:pb-[max(28px,env(safe-area-inset-bottom))]',
    footerInner: 'mx-auto max-w-thread',
  },
  'copilot-view': {
    scrollContainer:
      'min-h-0 flex-1 overflow-y-auto overflow-x-hidden pt-2 pb-4 [overflow-anchor:none]',
    sizer: 'relative w-full',
    rowGap: 'pb-4',
    userRow: 'group/user flex flex-col items-end gap-2 pt-2',
    attachmentWidth: 'max-w-[80%]',
    userBubble: cn(THREAD_USER_BUBBLE_CLASS, 'max-w-[80%]'),
    assistantRow: 'group/msg',
    footer: 'pb-3',
    footerInner: '',
  },
} as const

const COPILOT_GUTTER_CLASS = { md: 'px-3', sm: 'px-2' } as const

const EMPTY_BLOCKS: ContentBlock[] = []

interface InteractionPairing {
  answers?: string[]
  credentialSubmission?: CredentialSubmissionPayload
  /** The user talked past the credential card instead of submitting it. */
  credentialAbandoned?: boolean
}

/** The last pairing computed for each assistant message, with the inputs it came from. */
const pairingCache = new WeakMap<
  ChatMessage,
  { answer: ChatMessage | undefined; superseded: boolean; pairing: InteractionPairing | null }
>()

/**
 * What an assistant message's question or credential card pairs with: the answers or submission in
 * the user message after it, or, for a credential card the user talked past, abandonment (the turn
 * is over, so it collapses to the recap rather than sitting as a live form nobody can complete).
 * Messages keep their identity across stream flushes, so the result is cached on them and an
 * unchanged pair returns the same arrays and objects.
 */
function pairInteraction(
  message: ChatMessage,
  answer: ChatMessage | undefined,
  superseded: boolean
): InteractionPairing | null {
  const cached = pairingCache.get(message)
  if (cached && cached.answer === answer && cached.superseded === superseded) return cached.pairing
  const pairing = computeInteractionPairing(message.content, answer?.content, superseded)
  pairingCache.set(message, { answer, superseded, pairing })
  return pairing
}

function computeInteractionPairing(
  content: string | undefined,
  answer: string | undefined,
  superseded: boolean
): InteractionPairing | null {
  if (answer && content?.includes('</question>')) {
    const questions = parseLastQuestionTag(content)
    const answers = questions ? parseQuestionAnswerMessage(questions, answer) : null
    if (answers) return { answers }
  }
  if (!content?.includes('</credential>')) return null
  const credentials = parseLastCredentialTag(content)
  const credentialSubmission =
    answer && credentials ? parseCredentialSubmissionProgress(credentials, answer) : null
  if (credentialSubmission) return { credentialSubmission }
  return superseded ? { credentialAbandoned: true } : null
}

interface UserMessageRowProps {
  content: string
  contexts?: ChatMessageContext[]
  attachments?: ChatMessageAttachment[]
  rowClassName: string
  /** The gap below a turn; a message with text takes it as its Copy lane instead. */
  rowGapClassName: string
  bubbleClassName: string
  attachmentWidthClassName: string
  /** Index of each loaded message by id, to tell whether a quote's source can be shown. */
  messageIndexById: ReadonlyMap<string, number>
  onQuoteSelect: (sourceMessageId: string) => void
}

type SentQuote = ChatMessageContext & { text: string; sourceMessageId: string }

function isSentQuote(context: ChatMessageContext): context is SentQuote {
  return context.kind === 'chat_quote' && Boolean(context.text && context.sourceMessageId)
}

/** Label every quote carries into the composer; repeats are numbered on insert. */
const QUOTE_LABEL = 'Quote'

function preventSelectionLoss(event: React.PointerEvent) {
  event.preventDefault()
}

function describeAutomatedTurn(
  origin: TurnOrigin,
  content: string,
  workspaceId?: string
): { label: string; text: string; note?: string } {
  const turn = parseAutomatedTurn(origin, content)
  if (turn?.origin === 'task') {
    return {
      label: 'Background task',
      text: watchLabel(turn.task, workspaceId),
      note: turn.task.note || undefined,
    }
  }
  if (turn?.origin === 'job') return { label: `Scheduled job · ${turn.run}`, text: turn.title }
  return origin === 'task'
    ? { label: 'Background task', text: 'Task finished' }
    : { label: 'Scheduled job', text: 'Run started' }
}

/**
 * A turn automation opened (mothership 21-background-tasks.md §6.4): a message in the user's
 * lane, labeled with what sent it. A background task shows the same line as its watch row; a
 * scheduled job shows its title and run.
 */
interface AutomatedTurnRowProps {
  origin: TurnOrigin
  content: string
  rowClassName: string
  bubbleClassName: string
}

const AutomatedTurnRow = memo(function AutomatedTurnRow({
  origin,
  content,
  rowClassName,
  bubbleClassName,
}: AutomatedTurnRowProps) {
  const params = useParams<{ workspaceId?: string }>()
  useResourceNameRevision()
  const { label, text, note } = describeAutomatedTurn(origin, content, params?.workspaceId)
  const Icon = origin === 'task' ? Clock : Calendar
  const bubble = (
    <div className={bubbleClassName}>
      <UserMessageContent content={text} />
    </div>
  )
  return (
    <div className={rowClassName}>
      <h2 className='flex items-center gap-2 text-caption leading-4.5 text-[var(--text-muted)]'>
        <Icon aria-hidden className='size-3.5 text-[var(--text-icon)]' />
        {label}
      </h2>
      {note ? (
        <Tooltip.Root>
          <Tooltip.Trigger asChild>{bubble}</Tooltip.Trigger>
          <Tooltip.Content>{note}</Tooltip.Content>
        </Tooltip.Root>
      ) : (
        bubble
      )}
    </div>
  )
})

const UserMessageRow = memo(function UserMessageRow({
  content,
  contexts,
  attachments,
  rowClassName,
  rowGapClassName,
  bubbleClassName,
  attachmentWidthClassName,
  messageIndexById,
  onQuoteSelect,
}: UserMessageRowProps) {
  const hasAttachments = Boolean(attachments?.length)
  const quotes = contexts?.filter(isSentQuote) ?? []
  return (
    <div className={cn(rowClassName, !content && rowGapClassName)}>
      <h2 className='sr-only'>You said</h2>
      {quotes.map((quote) => {
        const canShowSource = messageIndexById.has(quote.sourceMessageId)
        return (
          <button
            key={quote.label}
            type='button'
            disabled={!canShowSource}
            onClick={() => onQuoteSelect(quote.sourceMessageId)}
            className={cn(
              'flex min-w-0 items-start gap-2 rounded-sm text-left text-caption leading-4.5 text-[var(--text-muted)] transition-colors',
              focusRingOutsetClass,
              canShowSource && 'cursor-pointer hover-hover:text-[var(--text-primary)]',
              attachmentWidthClassName
            )}
          >
            <TextQuote className='mt-0.5 size-3.5 shrink-0 text-[var(--text-icon)]' />
            <span className='line-clamp-2 min-w-0 break-words'>{quote.text}</span>
          </button>
        )
      })}
      {hasAttachments && (
        <ChatMessageAttachments
          attachments={attachments ?? []}
          align='end'
          className={attachmentWidthClassName}
        />
      )}
      <div className={bubbleClassName} data-chat-find-content>
        <UserMessageContent content={content} contexts={contexts} />
      </div>
      {/* Copy sits in the gap under the bubble rather than adding to it: its 16px lane plus the
          row's 8px gap is the turn gap, so the space below a question matches the space below an
          answer's actions. The button overflows the lane, invisible until hover or focus. */}
      {content && (
        <div className='flex h-4 items-center opacity-0 transition-opacity group-hover/user:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100'>
          <CopyButton value={content} label='Copy message' size='md' edge='end' />
        </div>
      )}
    </div>
  )
})

interface AssistantMessageRowProps {
  message: ChatMessage
  prepareContentForCopy: (content: string) => ClipboardContent
  isStreaming: boolean
  isLast: boolean
  precedingUserContent: string | undefined
  requestMode?: ChatMessage['requestMode']
  /** Transcript-derived answers for this message's question card (renders the recap). */
  questionAnswers?: string[]
  /** Transcript-derived status payload for this message's credential card. */
  credentialSubmission?: CredentialSubmissionPayload
  /** The user moved on without submitting this message's credential card. */
  credentialAbandoned?: boolean
  rowClassName: string
  onOptionSelect?: (id: string) => void
  onAnimatingChange?: (animating: boolean) => void
  /** Resends the turn's question; the latest turn passes it, shown only when the turn failed. */
  onRetry?: () => void
}

const AssistantMessageRow = memo(function AssistantMessageRow({
  message,
  prepareContentForCopy,
  isStreaming,
  isLast,
  precedingUserContent,
  requestMode,
  questionAnswers,
  credentialSubmission,
  credentialAbandoned,
  rowClassName,
  onOptionSelect,
  onAnimatingChange,
  onRetry,
}: AssistantMessageRowProps) {
  const hasActionReview = useHasAssistantActionReview()
  useCustomBlockOverlayVersion()
  const { hasEditRole } = useUserPermissionsContext()
  const blocks = message.contentBlocks ?? EMPTY_BLOCKS
  const hasAnyBlocks = blocks.length > 0
  const trimmedContent = message.content?.trim() ?? ''
  const [dismissedQuestionTag, setDismissedQuestionTag] = useState<string | null>(null)

  const onAnimatingChangeRef = useRef(onAnimatingChange)
  onAnimatingChangeRef.current = onAnimatingChange
  const handlePhaseChange = useCallback((phase: MessagePhase) => {
    onAnimatingChangeRef.current?.(phase !== 'settled')
  }, [])

  const copyText = useMemo(
    () => getOrchestratorMessageText(blocks, message.content),
    [blocks, message.content]
  )
  const getCopyContent = useCallback(() => copyText, [copyText])

  // A trailing question or credential card replaces the copy/thumbs row while
  // active or answered. A question's raw tag is its dismissal identity so a
  // later question added to the same turn cannot inherit an earlier dismissal.
  const endsWithQuestion = trimmedContent.endsWith('</question>')
  const endsWithCredential = trimmedContent.endsWith('</credential>')
  const trailingCredentials = endsWithCredential ? parseLastCredentialTag(trimmedContent) : null
  const showsCredentialCard = trailingCredentials
    ? credentialTagHasVisibleCard(
        trailingCredentials,
        hasEditRole,
        message.requestMode ?? requestMode
      )
    : false
  const questionTag = endsWithQuestion
    ? trimmedContent.slice(trimmedContent.lastIndexOf('<question>'))
    : null
  const questionDismissed = questionTag !== null && dismissedQuestionTag === questionTag
  const handleQuestionDismiss = useCallback(() => {
    if (questionTag) setDismissedQuestionTag(questionTag)
  }, [questionTag])
  // Settle timing lives in MessageContent (the actions take the thinking
  // slot's place in the same render), so eligibility here is phase-free:
  // `phase: 'settled'` asks the helper "would a settled turn show them?".
  const actionsEligible =
    !hasActionReview &&
    shouldShowAssistantMessageActions({
      phase: 'settled',
      hasContent: Boolean(message.content) || hasAnyBlocks,
      endsWithInteraction: endsWithQuestion || showsCredentialCard,
      questionDismissed,
    })
  const actions = useMemo(
    () =>
      actionsEligible ? (
        <MessageActions
          content={message.content}
          getCopyContent={getCopyContent}
          hasCopyContent={Boolean(copyText.trim())}
          prepareContentForCopy={prepareContentForCopy}
          userQuery={precedingUserContent}
          messageId={message.id}
        />
      ) : undefined,
    [
      actionsEligible,
      message.content,
      message.id,
      getCopyContent,
      copyText,
      prepareContentForCopy,
      precedingUserContent,
    ]
  )

  const hasRenderableAssistant = assistantMessageHasRenderableContent(blocks, message.content ?? '')
  if (!hasRenderableAssistant && !trimmedContent && !isStreaming) {
    return null
  }

  /** Match the 16px prose/card gap when the card is the message's last visible content. */
  const showsInteractionCard =
    (endsWithQuestion && !questionDismissed) || showsCredentialCard || hasActionReview

  return (
    <div className={cn(rowClassName, showsInteractionCard && 'pb-4')}>
      <h2 className='sr-only'>Sim said</h2>
      <MessageContent
        messageId={message.id}
        imageRequestId={message.requestId}
        requestMode={message.requestMode ?? requestMode}
        blocks={blocks}
        fallbackContent={message.content}
        isStreaming={isStreaming}
        isLast={isLast}
        awaitingInteraction={hasActionReview}
        questionAnswers={questionAnswers}
        credentialSubmission={credentialSubmission}
        credentialAbandoned={credentialAbandoned}
        onOptionSelect={onOptionSelect}
        onQuestionDismiss={handleQuestionDismiss}
        onPhaseChange={handlePhaseChange}
        onRetry={onRetry}
        actions={actions}
      />
    </div>
  )
})

export function MothershipChat({
  SearchConnectionComponent,
  workspaceId,
  composer,
  composerAttachments,
  composerResourceActions,
  composerToolbarActions,
  messages: messagesProp,
  isSending,
  onRetryLoad,
  isRetryingLoad = false,
  chatUnavailable,
  isLoading = false,
  onSubmit,
  onComposerSubmit,
  onStopGeneration,
  messageQueue,
  editingQueuedId,
  dispatchingHeadId,
  onRemoveQueuedMessage,
  onSendQueuedMessage,
  onEditQueuedMessage,
  onCancelQueueEdit,
  userId,
  chatId,
  copyOnly,
  onContextAdd,
  onContextRemove,
  onViewSources,
  onNavigateToChat,
  onWorkspaceResourceSelect,
  onShowResource,
  draftScopeKey,
  composerKey,
  fileDropTarget,
  layout = 'mothership-view',
  gutter = 'md',
  reserveResourceHeader = true,
  initialScrollBlocked = false,
  active = true,
  animateInput = false,
  onInputAnimationEnd,
  className,
}: MothershipChatProps) {
  const queryClient = useQueryClient()
  const { hasEditRole } = useUserPermissionsContext()
  const olderMessagesStatus = useOlderMessagesStatus(chatId)
  const styles = LAYOUT_STYLES[layout]
  const gutterClass = layout === 'copilot-view' && COPILOT_GUTTER_CLASS[gutter]
  /** The deferred list may still end in the previous turn when a new send starts. */
  const liveLastMessage = messagesProp.at(-1)
  const streamingMessageId = isSending ? liveLastMessage?.id : undefined
  /**
   * Defer the streamed message list so its re-render (virtualizer + rows) is
   * low-priority: React yields it to urgent interactions (dragging/panning the
   * side-panel canvas, scrolling, typing), keeping those at 60fps instead of
   * starving the main thread on every streaming token.
   */
  const messages = useDeferredValue(messagesProp)
  const historyMessagesRef = useRef(messagesProp)
  historyMessagesRef.current = messagesProp
  const getHistoryMessages = useCallback(() => historyMessagesRef.current, [])
  const [lastRowAnimating, setLastRowAnimating] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const scrollElementRef = useRef<HTMLDivElement | null>(null)
  const sizerRef = useRef<HTMLDivElement | null>(null)
  const scrollerPaddingRef = useRef<{ top: number; bottom: number } | null>(null)
  const sizerFloorAppliedRef = useRef(0)
  const heldHighWaterRef = useRef(0)
  const floorChatRef = useRef<string | undefined>(undefined)
  const floorDrainRafRef = useRef(0)
  const prepareContentForCopy = useCallback(
    (content: string) =>
      workspaceId
        ? prepareCopyableMarkdown(
            content,
            (ref) => readCachedWorkspaceResourceRef(queryClient, workspaceId, ref),
            (ref) => fetchWorkspaceResourceRef(queryClient, workspaceId, ref, { fresh: true })
          )
        : toCopyableMarkdown(content),
    [queryClient, workspaceId]
  )
  useEffect(() => () => cancelAnimationFrame(floorDrainRafRef.current), [])

  /**
   * Sizer floor while streaming: `scrollHeight` must never dip below the
   * current viewport bottom. Streaming markdown re-parse emits transient
   * row-height shrinks; when they pull scrollHeight under
   * `scrollTop + clientHeight`, the browser clamps `scrollTop` and the pinned
   * transcript visibly drops, then the chase glides it back. Flooring the
   * sizer prevents that clamp while never ADDING space, so an estimate
   * correction (a fresh row measuring smaller than ROW_HEIGHT_ESTIMATE)
   * releases immediately instead of holding phantom space the chase would
   * scroll into and bounce back out of. {@link nextSizerFloor} owns the value
   * and the invariant that keeps it honest.
   *
   * Active on the same signal as auto-scroll: the reveal keeps re-parsing
   * markdown (and shrinking) after the network stream closes, so the floor
   * must hold through `lastRowAnimating` too.
   *
   * Release is DRAINED, not cliffed: while active the floor forbids
   * scrollHeight from dropping, so permanent shrinks over the turn accrue as
   * phantom space (debt). Clearing min-height in one commit released that
   * whole debt as a single clamp — the end-of-turn downward jump. Instead the
   * floor glides down to the natural size at the chase's rate; the browser's
   * clamp follows a few px per frame, which reads as the same eased settle as
   * the rest of the stream. Instant-clears when the debt is sub-pixel or the
   * user isn't pinned (shrinking below-viewport space is invisible then).
   */
  const floorActive = isSending || lastRowAnimating
  useLayoutEffect(() => {
    const sizer = sizerRef.current
    const el = scrollElementRef.current
    if (!sizer || !el) return
    // A chat switch replaces the entire transcript, so a floor held for the
    // previous one is meaningless — and its high-water mark would otherwise
    // hand a short chat the tall chat's space for as long as the outgoing
    // turn's `lastRowAnimating` keeps the floor engaged. Released outright
    // rather than drained: the switch re-lands the viewport anyway, so there
    // is no eased settle to preserve. A pending chat adopting its id is the
    // SAME conversation, so it must not release mid-turn.
    if (floorChatRef.current !== chatId) {
      const isPendingPersist = floorChatRef.current === undefined && chatId !== undefined
      floorChatRef.current = chatId
      if (!isPendingPersist) {
        cancelAnimationFrame(floorDrainRafRef.current)
        floorDrainRafRef.current = 0
        sizerFloorAppliedRef.current = 0
        heldHighWaterRef.current = 0
        sizer.style.minHeight = ''
      }
    }
    if (!floorActive) {
      heldHighWaterRef.current = 0
      if (sizerFloorAppliedRef.current === 0) return
      // A drain already in flight keeps its own rAF cadence — settle-burst
      // commits re-enter this branch and must not add extra steps in layout,
      // which would accelerate the release past the eased rate.
      if (floorDrainRafRef.current !== 0) return
      scrollerPaddingRef.current = null
      const drain = () => {
        const target = virtualizer.getTotalSize()
        const current = sizerFloorAppliedRef.current
        if (current === 0) {
          floorDrainRafRef.current = 0
          return
        }
        // Instant-clear when the whole remaining debt sits BELOW the
        // viewport (debt ≤ distance-from-bottom), where the shrink is
        // invisible, or under reduced motion. A merely-unpinned viewport with
        // debt larger than its slack would still clamp, so it keeps the eased
        // drain instead.
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight
        const debt = current - target
        if (debt <= 1 || debt <= distance || prefersReducedMotion()) {
          sizerFloorAppliedRef.current = 0
          floorDrainRafRef.current = 0
          sizer.style.minHeight = ''
          return
        }
        const next = Math.floor(current - Math.max(1, debt * SMOOTH_CHASE_RATE))
        sizerFloorAppliedRef.current = next
        sizer.style.minHeight = `${next}px`
        floorDrainRafRef.current = requestAnimationFrame(drain)
      }
      floorDrainRafRef.current = requestAnimationFrame(drain)
      return
    }
    cancelAnimationFrame(floorDrainRafRef.current)
    floorDrainRafRef.current = 0
    /**
     * Rows not measured yet count at their estimated height, and a floor taken from that holds
     * space no content fills until the turn ends, with the messages pushed out above it. A chat
     * opened mid-turn starts this way.
     */
    const renderedRows = virtualizer.getVirtualItems()
    /** `itemSizeCache` holds only sizes measured from the DOM, never estimates. */
    const isMeasured =
      renderedRows.length > 0 && renderedRows.every((row) => virtualizer.itemSizeCache.has(row.key))
    if (!isMeasured) return
    if (!scrollerPaddingRef.current) {
      const style = getComputedStyle(el)
      scrollerPaddingRef.current = {
        top: Number.parseFloat(style.paddingTop),
        bottom: Number.parseFloat(style.paddingBottom),
      }
    }
    const padding = scrollerPaddingRef.current
    const { floor, highWater } = nextSizerFloor({
      previousHighWater: heldHighWaterRef.current,
      appliedFloor: sizerFloorAppliedRef.current,
      contentHeight: virtualizer.getTotalSize(),
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
      paddingTop: padding.top,
      paddingBottom: padding.bottom,
    })
    heldHighWaterRef.current = highWater
    // Dead-band: the floor feeds back into its own inputs (a floored value can
    // land a fraction BELOW the extent, the browser clamps scrollTop, and the
    // next commit re-derives from the clamped position — a visible ~1px×N
    // downward cascade on fractional-scrollTop displays). Sub-pixel deltas are
    // rounding noise from that loop, never real growth; only apply real moves.
    if (Math.abs(floor - sizerFloorAppliedRef.current) <= 1) return
    sizerFloorAppliedRef.current = floor
    sizer.style.minHeight = `${floor}px`
  })

  const hasMessages = messages.length > 0
  const showsLoadError = Boolean(onRetryLoad || chatUnavailable) && !hasMessages
  const scrollEdges = useScrollEdges(scrollElementRef, {
    contentRef: sizerRef,
    enabled: (!isLoading && !showsLoadError) || hasMessages,
  })

  const { keys: rowKeyByIndex, questions: precedingUserByIndex } = useMemo(
    () => turnRows(messages),
    [messages]
  )

  /**
   * Pairs each assistant question/credential card with the user message that
   * completed it. The paired user message is hidden — the answered card IS the
   * user turn — and the assistant row renders a recap both live and on reload.
   * Each pairing is cached on its message objects (see {@link pairInteraction}),
   * so a stream flush neither re-parses answered cards nor hands their rows new
   * props.
   */
  const interactionPairing = useMemo(() => {
    const answersByIndex: Array<string[] | undefined> = []
    const credentialSubmissionByIndex: Array<CredentialSubmissionPayload | undefined> = []
    const credentialAbandonedByIndex: Array<boolean | undefined> = []
    const hiddenUserByIndex: Array<boolean | undefined> = []
    let lastUserIndex = -1
    for (const [index, message] of messages.entries()) {
      if (message.role === 'user') lastUserIndex = index
    }
    for (const [index, message] of messages.entries()) {
      if (message.role !== 'assistant') continue
      // Check the surrounding user turns BEFORE scanning content: a pairing
      // needs an answering message and abandonment needs a later one, and this
      // skips the still-growing streaming message (always the last row).
      const next = messages[index + 1]
      const answer = next?.role === 'user' && next.content ? next : undefined
      const superseded = index < lastUserIndex
      if (!answer && !superseded) continue
      const pairing = pairInteraction(message, answer, superseded)
      if (!pairing) continue
      answersByIndex[index] = pairing.answers
      credentialSubmissionByIndex[index] = pairing.credentialSubmission
      credentialAbandonedByIndex[index] = pairing.credentialAbandoned
      if (pairing.answers || pairing.credentialSubmission) hiddenUserByIndex[index + 1] = true
    }
    return {
      answersByIndex,
      credentialSubmissionByIndex,
      credentialAbandonedByIndex,
      hiddenUserByIndex,
    }
  }, [messages])

  /** Keep the current user and assistant mounted while the measured virtual range catches up. */
  let lastUserIndex = -1
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === 'user') {
      lastUserIndex = index
      break
    }
  }
  const lastIndex = messages.length - 1
  const lastRowKey = lastIndex >= 0 ? rowKeyByIndex[lastIndex] : undefined
  /** A new last row starts settled; it reports its own animation once it mounts. */
  const [animatingRowKey, setAnimatingRowKey] = useState(lastRowKey)
  if (animatingRowKey !== lastRowKey) {
    setAnimatingRowKey(lastRowKey)
    setLastRowAnimating(false)
  }

  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range)
      for (const index of [lastUserIndex, lastIndex]) {
        if (index >= 0 && !indexes.includes(index)) indexes.push(index)
      }
      return indexes.sort((a, b) => a - b)
    },
    [lastIndex, lastUserIndex]
  )

  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollElementRef.current,
    estimateSize: (index) => {
      const estimate = ROW_HEIGHT_ESTIMATE[layout]
      return messages[index]?.role === 'user' ? estimate.user : estimate.assistant
    },
    overscan: OVERSCAN,
    getItemKey: (index) => rowKeyByIndex[index] ?? index,
    rangeExtractor,
    // Measure in a rAF instead of synchronously inside ResizeObserver delivery.
    // A window resize re-wraps every row once the chat column falls under the
    // 48rem cap — which is exactly what happens while the resource panel is
    // open — and each synchronous re-measure writes scrollTop and copies the
    // size cache mid-callback, so the frame re-lays-out once per visible row.
    useAnimationFrameWithResizeObserver: true,
    useCachedMeasurements: !active,
  })

  const find = useChatFind({
    chatId,
    messages,
    hiddenUserByIndex: interactionPairing.hiddenUserByIndex,
    containerRef,
    scrollElementRef,
    virtualizer,
  })
  const {
    ref: autoScrollRef,
    release: releaseAutoScroll,
    follow: followAutoScroll,
    isAtLatest,
  } = useAutoScroll(isSending || lastRowAnimating, find.isOpen)
  const setScrollElement = useCallback(
    (el: HTMLDivElement | null) => {
      scrollElementRef.current = el
      autoScrollRef(el)
    },
    [autoScrollRef]
  )

  /**
   * Instance property — silently ignored if passed as a `useVirtualizer`
   * option. Skips scroll compensation for the streaming last row: it starts
   * above the viewport but grows at its bottom edge, so the default dragged
   * the viewport down in lockstep with growth even after the user scrolled
   * away. Other rows keep the library default.
   */
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
    item.index !== lastIndex && item.start < (instance.scrollElement?.scrollTop ?? 0)

  /**
   * Keep a bottom-pinned transcript pinned when the scroll container resizes.
   * Growing or shrinking the multi-line input (or resizing the panel/window)
   * changes the container height while `scrollTop` stays put, which silently
   * unpins the chat from the bottom — the last message slides behind the
   * input. Pinned-ness is sampled on every scroll (before the resize lands),
   * so a user who scrolled up is never yanked back down.
   *
   * Hiding the chat (`display: none`, while the resource panel covers it) drops
   * the container's scroll position, so it would come back at the oldest
   * message. Nothing is sampled while it is hidden, and showing it again puts
   * it back where it was: at the bottom, or at the reader's own position.
   */
  useEffect(() => {
    const el = scrollElementRef.current
    if (!el) return
    let hidden = el.clientHeight === 0
    let wasAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= PIN_THRESHOLD
    let lastScrollTop = el.scrollTop
    const onScroll = () => {
      if (hidden || el.clientHeight === 0) return
      wasAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= PIN_THRESHOLD
      lastScrollTop = el.scrollTop
    }
    const observer = new ResizeObserver(() => {
      const revealed = hidden && el.clientHeight > 0
      hidden = el.clientHeight === 0
      if (hidden) return
      if (!revealed) {
        if (wasAtBottom) el.scrollTop = el.scrollHeight - el.clientHeight
        return
      }
      // Rows that changed while hidden (a reply that finished, a new width) re-measure after
      // this, so land on the last row and let the virtualizer re-aim as they do.
      const lastRow = virtualizer.options.count - 1
      if (!wasAtBottom) el.scrollTop = lastScrollTop
      else if (lastRow >= 0) virtualizer.scrollToIndex(lastRow, { align: 'end' })
    })
    el.addEventListener('scroll', onScroll, { passive: true })
    observer.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      observer.disconnect()
    }
  }, [virtualizer])

  /**
   * Older messages load in above the newest window while the chat is open, pushing every row
   * below them down. A viewport at the bottom is re-pinned to the last row, which also keeps a
   * landing scroll aimed at it rather than at the index it had before the insert; any other
   * viewport moves down by the inserted height and keeps showing what the user was reading.
   */
  const firstRowKeyRef = useRef<string | undefined>(undefined)
  const firstRowKey = rowKeyByIndex[0]
  useLayoutEffect(() => {
    const previousFirstRowKey = firstRowKeyRef.current
    firstRowKeyRef.current = firstRowKey
    if (!previousFirstRowKey || previousFirstRowKey === firstRowKey) return
    const shiftedIndex = rowKeyByIndex.indexOf(previousFirstRowKey)
    const shifted = shiftedIndex > 0 ? virtualizer.measurementsCache[shiftedIndex] : undefined
    const first = virtualizer.measurementsCache[0]
    const scrollElement = scrollElementRef.current
    if (!shifted || !first || !scrollElement) return
    const inserted = shifted.start - first.start
    const { scrollTop, scrollHeight, clientHeight } = scrollElement
    if (scrollHeight - inserted - scrollTop - clientHeight <= PIN_THRESHOLD) {
      virtualizer.scrollToIndex(lastIndex, { align: 'end' })
    } else {
      virtualizer.scrollToOffset(scrollTop + inserted)
    }
  }, [firstRowKey, lastIndex, rowKeyByIndex, virtualizer])

  const scrolledChatRef = useRef<string | undefined | typeof UNSCROLLED>(UNSCROLLED)
  const userInputRef = useRef<UserInputHandle>(null)
  const messageQueueRef = useRef(messageQueue)
  useEffect(() => {
    messageQueueRef.current = messageQueue
  }, [messageQueue])

  const onSubmitRef = useRef(onSubmit)
  useEffect(() => {
    onSubmitRef.current = onSubmit
  }, [onSubmit])
  const stableOnOptionSelect = useCallback((id: string) => {
    onSubmitRef.current(id)
  }, [])

  /** The question that started the latest turn, which `Try again` sends again. */
  const retryQuestion = precedingUserByIndex[messages.length - 1]
  const retryQuestionRef = useRef(retryQuestion)
  retryQuestionRef.current = retryQuestion
  const retryLatestTurn = useCallback(() => {
    const question = retryQuestionRef.current
    if (!question) return
    onSubmitRef.current(
      question.content,
      question.fileAttachments,
      question.contexts?.filter(isChatContext)
    )
  }, [])
  const canRetryLatestTurn = !isSending && Boolean(retryQuestion) && !retryQuestion?.origin

  const handleSendQueuedHead = useCallback(() => {
    /** The first Enter can enqueue before this component has rendered the new queue. */
    void onSendQueuedMessage()
  }, [onSendQueuedMessage])

  const handleEditQueued = useCallback(
    (id: string) => {
      const msg = onEditQueuedMessage(id)
      if (!msg || !userInputRef.current) return false
      userInputRef.current.loadQueuedMessage(msg)
      return true
    },
    [onEditQueuedMessage, userInputRef]
  )

  const handleEditQueuedTail = useCallback(() => {
    const tail = messageQueueRef.current[messageQueueRef.current.length - 1]
    if (!tail) return false
    return handleEditQueued(tail.id)
  }, [handleEditQueued])

  /** Keyed on ids alone so streamed content never rebuilds the index or re-renders user rows. */
  const messageIdsKey = messages.map((message) => message.id).join('\u0000')
  const messageIndexById = useMemo(
    () =>
      new Map(messageIdsKey ? messageIdsKey.split('\u0000').map((id, index) => [id, index]) : []),
    [messageIdsKey]
  )
  const showQuoteSource = useCallback(
    (sourceMessageId: string) => {
      const index = messageIndexById.get(sourceMessageId)
      if (index === undefined) return
      releaseAutoScroll()
      virtualizer.scrollToIndex(index, { align: 'start' })
    },
    [messageIndexById, releaseAutoScroll, virtualizer]
  )

  /** A keyboard jump moves focus to the default composer, or the chat when a surface brings its own. */
  const jumpToLatest = (fromKeyboard: boolean) => {
    virtualizer.scrollToIndex(lastIndex, { align: 'end' })
    followAutoScroll()
    if (!fromKeyboard) return
    if (userInputRef.current) userInputRef.current.focus()
    else containerRef.current?.focus()
  }

  /** Quotes attach to the default composer; a surface that brings its own composer opts out. */
  const { pendingQuote, clearPendingQuote, replyChipRef } = useQuoteSelection({
    enabled: !composer && !isLoading && !showsLoadError,
    sizerRef,
    scrollElementRef,
  })
  const handleReplyToSelection = () => {
    if (!pendingQuote) return
    userInputRef.current?.attachQuote({
      kind: 'chat_quote',
      label: QUOTE_LABEL,
      ...pendingQuote.quote,
    })
    window.getSelection()?.removeAllRanges()
    clearPendingQuote()
  }

  /**
   * A drag-selection that overshoots a message's last line crosses the row
   * wrappers' block boundaries, which the clipboard serializer renders as
   * trailing newlines — every copied response pasted with blank lines
   * appended. Rewrite the plain-text flavor trimmed; the rich flavor is
   * re-serialized from the selection so formatted pastes keep working.
   */
  const handleCopy = useCallback((event: React.ClipboardEvent) => {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !event.clipboardData) return
    const text = selection.toString()
    const trimmed = text.replace(/\s+$/, '')
    if (trimmed === text) return
    event.preventDefault()
    event.clipboardData.setData('text/plain', trimmed)
    const html = document.createElement('div')
    for (let i = 0; i < selection.rangeCount; i++) {
      html.appendChild(selection.getRangeAt(i).cloneContents())
    }
    event.clipboardData.setData('text/html', html.innerHTML)
  }, [])

  /**
   * Land at the most recent message once per chat — on open and when switching
   * chats. The ref tracks which `chatId` we last scrolled for (seeded with
   * {@link UNSCROLLED} so a pending, id-less chat still scrolls on first mount),
   * so it re-fires on a genuine chat switch, including between chats of equal
   * length. A pending chat persisting its id (`undefined` → string) is the SAME
   * conversation, so adopt the id without re-scrolling — otherwise the viewport
   * would snap back to the bottom after the user scrolled up mid-stream. Runs
   * before paint so a long transcript never flashes at the top. Subsequent
   * growth within the same chat is handled by {@link useAutoScroll}'s streaming
   * sticky-scroll, not here.
   */
  useLayoutEffect(() => {
    const scrolledFor = scrolledChatRef.current
    if (!hasMessages || initialScrollBlocked || scrolledFor === chatId) return
    const isPendingPersist = scrolledFor === undefined && chatId !== undefined
    scrolledChatRef.current = chatId
    if (isPendingPersist) return
    virtualizer.scrollToIndex(lastIndex, { align: 'end' })
  }, [chatId, hasMessages, initialScrollBlocked, lastIndex, virtualizer])

  /**
   * With find closed, the user's own send snaps the viewport to their message: sending is the intent
   * to watch the reply, and the streaming sticky-scroll only engages when already pinned
   * to the bottom — from a scrolled-up position a fresh turn would stream out of view
   * (verified live, three-for-three, during the revamp browser pass).
   */
  // The send commit appends the user message AND the live-assistant placeholder together,
  // so the LAST row is never the user's — track the newest user message wherever it sits.
  const lastUserMessageId = messages[lastUserIndex]?.id
  const scrolledForUserMsgRef = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!lastUserMessageId || scrolledForUserMsgRef.current === lastUserMessageId) return
    if (find.isOpen || (isSending && initialScrollBlocked)) return
    scrolledForUserMsgRef.current = lastUserMessageId
    if (!isSending) return
    virtualizer.scrollToIndex(lastIndex, { align: 'end' })
  }, [lastUserMessageId, lastIndex, isSending, initialScrollBlocked, virtualizer, find.isOpen])

  const virtualItems = virtualizer.getVirtualItems()
  const receiptQueryOwners = new Map<string, string>()
  const mountedReceiptMessages = new Map<string, string[]>()
  for (const item of virtualItems) {
    const message = messages[item.index]
    if (message.streamId) {
      receiptQueryOwners.set(message.streamId, message.id)
      const ids = mountedReceiptMessages.get(message.streamId) ?? []
      ids.push(message.id)
      mountedReceiptMessages.set(message.streamId, ids)
    }
  }

  return (
    <ChatSurfaceProvider
      SearchConnectionComponent={SearchConnectionComponent}
      chatId={chatId}
      userId={userId}
      copyOnly={copyOnly}
      onContextAdd={onContextAdd}
      onContextRemove={onContextRemove}
      onViewSources={onViewSources}
      onNavigateToChat={onNavigateToChat}
      onWorkspaceResourceSelect={onWorkspaceResourceSelect}
      onShowResource={onShowResource}
    >
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- catches the find shortcuts as they bubble from anywhere in the chat */}
      <div
        ref={containerRef}
        onKeyDown={find.onKeyDown}
        tabIndex={-1}
        className={cn(
          'relative flex h-full min-h-0 min-w-0 flex-col [&::highlight(chat-find)]:bg-[var(--highlight-search)] [&::highlight(chat-find)]:text-[var(--text-primary)] [&::highlight(chat-find-active)]:bg-[var(--highlight-search-active)] [&::highlight(chat-find-active)]:text-[var(--text-primary)] [&::highlight(chat-find-active)]:underline [&::highlight(chat-find-active)]:decoration-[var(--warning)] [&::highlight(chat-find-active)]:decoration-2',
          layout === 'mothership-view' && 'max-md:h-auto max-md:flex-1',
          layout === 'mothership-view' &&
            reserveResourceHeader &&
            'max-md:mt-[var(--resource-header-controls-height)]',
          className
        )}
      >
        <TurnStatus
          isResponding={isSending}
          lastMessageId={liveLastMessage?.id}
          outcome={turnOutcome(liveLastMessage)}
          awaiting={awaitingAnnouncement(
            liveLastMessage,
            hasEditRole,
            precedingUserByIndex[messages.length - 1]?.requestMode
          )}
        />
        {find.isOpen && (
          <FindBar
            ariaLabel='Find in chat'
            query={find.query}
            onQueryChange={find.onQueryChange}
            onNext={find.next}
            onPrev={find.prev}
            onClose={find.close}
            count={find.count}
            currentIndex={find.currentIndex}
            truncated={find.truncated}
            isLoading={find.isStale}
            canNavigate={!find.isStale}
            inputRef={find.inputRef}
          />
        )}
        <div
          ref={setScrollElement}
          className={cn(
            styles.scrollContainer,
            gutterClass,
            /* Clears the floating panel toggle when no header row sits above the thread. */
            layout === 'mothership-view' && (reserveResourceHeader ? 'pt-12' : 'pt-6'),
            /* A landscape phone keeps the thread its height: the header row already clears it. */
            layout === 'mothership-view' && 'max-md:[@media(max-height:500px)]:pt-2',
            scrollFadeClass,
            overflowFadeSizeClass
          )}
          {...scrollFadeAttributes(scrollEdges)}
          role='region'
          aria-label='Messages'
          onCopy={handleCopy}
        >
          {isLoading && !hasMessages ? (
            <div className='flex h-full'>
              <LoadingStatus>Loading chat…</LoadingStatus>
            </div>
          ) : chatUnavailable && showsLoadError ? (
            <EmptyState
              title='This chat is unavailable'
              inset='page'
              action={
                'onNewChat' in chatUnavailable ? (
                  <Chip leftIcon={Plus} onClick={chatUnavailable.onNewChat}>
                    New chat
                  </Chip>
                ) : (
                  <ChipLink href={chatUnavailable.newChatHref} leftIcon={Plus}>
                    New chat
                  </ChipLink>
                )
              }
            />
          ) : onRetryLoad && showsLoadError ? (
            <ResourceLoadError
              message="Couldn't load chat"
              onRetry={onRetryLoad}
              isRetrying={isRetryingLoad}
            />
          ) : (
            <div
              ref={sizerRef}
              className={styles.sizer}
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualItems.map((virtualItem) => {
                const index = virtualItem.index
                const msg = messages[index]
                const isLast = index === lastIndex
                // A live reply's id is client-only until the refetch swaps in the
                // persisted one, so a quote taken from it could never find its source.
                const isQuotable =
                  msg.role === 'assistant'
                    ? !isLiveAssistantMessageId(msg.id)
                    : !msg.origin && !interactionPairing.hiddenUserByIndex[index]
                return (
                  <div
                    key={virtualItem.key}
                    data-index={index}
                    {...(isQuotable ? quoteSourceAttributes(msg) : {})}
                    ref={virtualizer.measureElement}
                    /* Positioned with a real `top`, NOT `top-0` + translateY:
                       text selection maps a drag's start point to a text
                       position via the rows' LAYOUT boxes, and with every row
                       laid out at y=0 a drag starting in the gutter anchors in
                       the wrong row — selections ran upward from a downward
                       drag. Transforms move paint and hit-testing but not the
                       layout box that mapping falls back to. */
                    className='absolute left-0 w-full'
                    style={{ top: virtualItem.start }}
                  >
                    {index === 0 && olderMessagesStatus && chatId && (
                      <div className={cn('flex justify-center', styles.rowGap)}>
                        {olderMessagesStatus === 'loading' ? (
                          <LoadingStatus inline>Loading earlier messages…</LoadingStatus>
                        ) : (
                          <ResourceLoadError
                            inline
                            message="Couldn't load earlier messages"
                            onRetry={() => retryOlderMothershipChatMessages(queryClient, chatId)}
                            isRetrying={false}
                          />
                        )}
                      </div>
                    )}
                    <AssistantActionReviewMessage
                      messageId={msg.id}
                      mountedMessageIds={
                        (msg.streamId && mountedReceiptMessages.get(msg.streamId)) || [msg.id]
                      }
                      mountedReceiptTurnCount={receiptQueryOwners.size}
                      isReceiptQueryOwner={
                        !msg.streamId || receiptQueryOwners.get(msg.streamId) === msg.id
                      }
                    >
                      {msg.role === 'user' ? (
                        interactionPairing.hiddenUserByIndex[index] ? null : msg.origin ? (
                          <AutomatedTurnRow
                            origin={msg.origin}
                            content={msg.content}
                            rowClassName={cn(styles.userRow, styles.rowGap)}
                            bubbleClassName={styles.userBubble}
                          />
                        ) : (
                          <UserMessageRow
                            content={msg.content}
                            contexts={msg.contexts}
                            attachments={msg.attachments}
                            rowClassName={styles.userRow}
                            rowGapClassName={styles.rowGap}
                            bubbleClassName={styles.userBubble}
                            attachmentWidthClassName={styles.attachmentWidth}
                            messageIndexById={messageIndexById}
                            onQuoteSelect={showQuoteSource}
                          />
                        )
                      ) : (
                        <AssistantMessageRow
                          message={msg}
                          prepareContentForCopy={prepareContentForCopy}
                          isStreaming={isLast && msg.id === streamingMessageId}
                          isLast={isLast}
                          precedingUserContent={precedingUserByIndex[index]?.content}
                          requestMode={precedingUserByIndex[index]?.requestMode}
                          questionAnswers={interactionPairing.answersByIndex[index]}
                          credentialSubmission={
                            interactionPairing.credentialSubmissionByIndex[index]
                          }
                          credentialAbandoned={interactionPairing.credentialAbandonedByIndex[index]}
                          rowClassName={cn(styles.assistantRow, styles.rowGap)}
                          onOptionSelect={isLast ? stableOnOptionSelect : undefined}
                          onAnimatingChange={isLast ? setLastRowAnimating : undefined}
                          onRetry={isLast && canRetryLatestTurn ? retryLatestTurn : undefined}
                        />
                      )}
                    </AssistantActionReviewMessage>
                  </div>
                )
              })}
              {pendingQuote && (
                <Chip
                  ref={replyChipRef}
                  variant='border-shadow'
                  leftIcon={TextQuote}
                  onPointerDown={preventSelectionLoss}
                  onClick={handleReplyToSelection}
                  className={cn(
                    'absolute z-10 -translate-x-1/2 select-none',
                    pendingQuote.side === 'above' && '-translate-y-full'
                  )}
                  style={{ top: pendingQuote.y, left: pendingQuote.left }}
                >
                  Reply
                </Chip>
              )}
            </div>
          )}
        </div>

        <JumpToLatest
          chatId={chatId}
          scrollElementRef={scrollElementRef}
          contentRef={sizerRef}
          enabled={hasMessages && !initialScrollBlocked}
          isAtLatest={isAtLatest}
          onJump={jumpToLatest}
        />

        <ComposerScrollArea
          className={cn(styles.footer, gutterClass, animateInput && 'animate-slide-in-bottom')}
          onAnimationEnd={animateInput ? onInputAnimationEnd : undefined}
        >
          <div className={styles.footerInner}>
            <QueuedMessages
              messageQueue={messageQueue}
              editingQueuedId={editingQueuedId}
              dispatchingHeadId={dispatchingHeadId}
              onRemove={onRemoveQueuedMessage}
              onSendNow={onSendQueuedMessage}
              onEdit={handleEditQueued}
              onCancelEdit={onCancelQueueEdit}
            />
            {!isLoading &&
              !showsLoadError &&
              (composer ?? (
                <UserInput
                  key={composerKey ?? draftScopeKey}
                  ref={userInputRef}
                  fileDropTarget={fileDropTarget}
                  onSubmit={onComposerSubmit ?? onSubmit}
                  attachments={composerAttachments}
                  resourceActions={composerResourceActions}
                  toolbarActions={composerToolbarActions}
                  isSending={isSending}
                  onStopGeneration={onStopGeneration}
                  isInitialView={false}
                  placeholder={hasMessages ? undefined : COMPOSER_PROMPT_PLACEHOLDER}
                  onSendQueuedHead={handleSendQueuedHead}
                  onEditQueuedTail={handleEditQueuedTail}
                  draftScopeKey={draftScopeKey}
                  getMessages={getHistoryMessages}
                />
              ))}
          </div>
        </ComposerScrollArea>
      </div>
    </ChatSurfaceProvider>
  )
}
