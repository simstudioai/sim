'use client'

import { memo, useState } from 'react'
import {
  Button,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  type ClipboardContent,
  cn,
  CopyButton,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  GitFork,
  MenuActionItems,
  ThumbsDown,
  ThumbsUp,
  ThumbsUpDown,
  toast,
} from '@sim/emcn'
import { useParams, useRouter } from 'next/navigation'
import { toastError } from '@/lib/api/client/error-toast'
import { countLabel } from '@/lib/core/utils/count-label'
import { isLiveAssistantMessageId } from '@/lib/mothership/chat/live-message-id'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useChatSurface } from '@/app/workspace/[workspaceId]/home/components/chat-surface-context'
import { useSubmitCopilotFeedback } from '@/hooks/queries/copilot-feedback'
import { useForkMothershipChat } from '@/hooks/queries/mothership-chats'
import { useFolderStore } from '@/stores/folders/store'

const ICON_CLASS = 'size-4'

interface MessageActionsProps {
  content: string
  getCopyContent?: () => string
  hasCopyContent?: boolean
  prepareContentForCopy?: (content: string) => ClipboardContent
  userQuery: string | undefined
  messageId?: string
}

type Rating = 'good' | 'bad'

const RATING_LABEL: Record<Rating, string> = { good: 'Good response', bad: 'Bad response' }

const RATING_OPTIONS = [
  { value: 'good', label: RATING_LABEL.good, icon: ThumbsUp },
  { value: 'bad', label: RATING_LABEL.bad, icon: ThumbsDown },
] as const

const RATED_LABEL: Record<Rating, string> = { good: 'Rated good', bad: 'Rated bad' }

export const MessageActions = memo(function MessageActions({
  content,
  getCopyContent,
  hasCopyContent,
  prepareContentForCopy,
  userQuery,
  messageId,
}: MessageActionsProps) {
  const router = useRouter()
  const params = useParams<{ workspaceId?: string; organizationId?: string }>()
  const owner = params.organizationId
    ? { organizationId: params.organizationId }
    : params.workspaceId
  const { chatId, copyOnly, onNavigateToChat } = useChatSurface()
  /** The rating whose details dialog is open; it stays set while the dialog animates closed. */
  const [pendingFeedback, setPendingFeedback] = useState<Rating>('good')
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  /** The rating given this session; it isn't read back, so it resets on reload. */
  const [rating, setRating] = useState<Rating | null>(null)
  const [feedbackText, setFeedbackText] = useState('')
  const submitFeedback = useSubmitCopilotFeedback()
  const forkChat = useForkMothershipChat(owner)

  const getClipboardContent = () => {
    const contentToCopy = getCopyContent?.() ?? content
    if (!contentToCopy) return null
    const copyContent = prepareContentForCopy?.(contentToCopy) ?? contentToCopy
    return typeof copyContent === 'string' && !copyContent ? null : copyContent
  }

  /** Picking a rating opens the details dialog for an optional note; sending records both. */
  const handleRatingSelect = (type: Rating) => {
    setPendingFeedback(type)
    setFeedbackText('')
    setFeedbackOpen(true)
  }

  const closeFeedback = () => setFeedbackOpen(false)

  const handleSubmitFeedback = () => {
    if (!chatId || !userQuery) return
    const submitted = pendingFeedback
    submitFeedback.mutate(
      {
        chatId,
        userQuery,
        agentResponse: content,
        isPositiveFeedback: submitted === 'good',
        feedback: feedbackText.trim() || undefined,
      },
      {
        onSuccess: () => setRating(submitted),
        onError: (error) => toastError("Couldn't send feedback", error),
      }
    )
    closeFeedback()
  }

  const handleFork = async () => {
    if (!owner || !chatId || !messageId || forkChat.isPending) return
    try {
      const result = await forkChat.mutateAsync({ chatId, upToMessageId: messageId })
      if (result.failedFileCopies) {
        toast.warning(`Couldn't copy ${countLabel(result.failedFileCopies, 'file')} to the fork`)
      }
      if (onNavigateToChat) {
        onNavigateToChat(result.id)
      } else if (params.organizationId) {
        router.push(organizationRoutes(params.organizationId).chat(result.id))
      } else {
        useFolderStore.getState().clearChatSelection()
        router.push(`/workspace/${params.workspaceId}/chat/${result.id}`)
      }
    } catch (error) {
      toastError("Couldn't fork chat", error)
    }
  }

  const canCopyContent = hasCopyContent ?? Boolean(content)
  const canSubmitFeedback = Boolean(!copyOnly && chatId && userQuery)
  // A live (just-streamed) assistant message carries a synthetic id that the
  // persisted transcript doesn't know — forking it would 400. The button
  // appears once the transcript refetch swaps in the persisted message id.
  const canFork = Boolean(
    !copyOnly && owner && chatId && messageId && !isLiveAssistantMessageId(messageId)
  )
  if (!canCopyContent && !canSubmitFeedback && !canFork) return null

  /** The first control sits on the reply's text edge. */
  const leadingControl = canCopyContent ? 'copy' : canSubmitFeedback ? 'rate' : 'fork'
  const edgeFor = (control: typeof leadingControl) =>
    leadingControl === control ? 'start' : undefined
  const pendingLabel = RATING_LABEL[pendingFeedback]

  return (
    <>
      <div className='flex items-center gap-1'>
        {canCopyContent && (
          <CopyButton
            value={getClipboardContent}
            label='Copy response'
            size='md'
            edge={edgeFor('copy')}
            mobileCompact
          />
        )}
        {canSubmitFeedback && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type='button'
                variant='quiet'
                size='icon'
                aria-label={rating ? RATED_LABEL[rating] : 'Rate response'}
                edge={edgeFor('rate')}
                mobileCompact
              >
                {rating === 'bad' ? (
                  <ThumbsDown className={cn(ICON_CLASS, 'fill-current')} />
                ) : rating === 'good' ? (
                  <ThumbsUp className={cn(ICON_CLASS, 'fill-current')} />
                ) : (
                  <ThumbsUpDown className={ICON_CLASS} />
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='start' width='menu'>
              <MenuActionItems
                actions={RATING_OPTIONS.map((option) => ({
                  id: option.value,
                  label: option.label,
                  icon: option.icon,
                  onSelect: () => handleRatingSelect(option.value),
                }))}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {canFork && (
          <Button
            type='button'
            variant='quiet'
            size='icon'
            aria-label='Fork in new chat'
            onClick={handleFork}
            disabled={forkChat.isPending}
            disabledReason='Forking chat'
            edge={edgeFor('fork')}
            mobileCompact
          >
            <GitFork className={ICON_CLASS} />
          </Button>
        )}
      </div>

      <ChipModal
        open={feedbackOpen}
        onOpenChange={setFeedbackOpen}
        srTitle={pendingLabel}
      >
        <ChipModalHeader onClose={closeFeedback}>{pendingLabel}</ChipModalHeader>
        <ChipModalBody>
          <ChipModalField
            type='textarea'
            title='Details'
            value={feedbackText}
            onChange={setFeedbackText}
            rows={6}
            minHeight={140}
            resizable
          />
        </ChipModalBody>
        <ChipModalFooter
          onCancel={closeFeedback}
          primaryAction={{ label: 'Send feedback', onClick: handleSubmitFeedback }}
        />
      </ChipModal>
    </>
  )
})
