'use client'

import { memo, useState } from 'react'
import {
  Button,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipSwitch,
  type ClipboardContent,
  cn,
  CopyButton,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  MenuActionItems,
  Split,
  ThumbsDown,
  ThumbsUp,
  toast,
} from '@sim/emcn'
import { useParams, useRouter } from 'next/navigation'
import { isApiClientError } from '@/lib/api/client/errors'
import { isLiveAssistantMessageId } from '@/lib/mothership/chat/live-message-id'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useChatSurface } from '@/app/workspace/[workspaceId]/home/components/chat-surface-context'
import { useSubmitCopilotFeedback } from '@/hooks/queries/copilot-feedback'
import { useForkMothershipChat } from '@/hooks/queries/mothership-chats'
import { useFolderStore } from '@/stores/folders/store'

const ICON_CLASS = 'size-4'
/** 28px action buttons, 4px apart; touch keeps a 44px target. */
const BUTTON_CLASS = 'pointer-coarse:size-11'

interface MessageActionsProps {
  content: string
  getCopyContent?: () => string
  hasCopyContent?: boolean
  prepareContentForCopy?: (content: string) => ClipboardContent
  userQuery: string | undefined
  requestId?: string
  messageId?: string
}

type Rating = 'good' | 'bad'

const RATING_OPTIONS = [
  { value: 'good', label: 'Good response', icon: ThumbsUp },
  { value: 'bad', label: 'Bad response', icon: ThumbsDown },
] as const

/** Fork refusals whose message tells the person what to do: the response is unfinished, or the chat is too long. */
const FORK_REFUSAL_STATUSES = new Set([409, 413])

export const MessageActions = memo(function MessageActions({
  content,
  getCopyContent,
  hasCopyContent,
  prepareContentForCopy,
  userQuery,
  requestId,
  messageId,
}: MessageActionsProps) {
  const router = useRouter()
  const params = useParams<{ workspaceId?: string; organizationId?: string }>()
  const owner = params.organizationId
    ? { organizationId: params.organizationId }
    : params.workspaceId
  const { chatId, copyOnly, onNavigateToChat } = useChatSurface()
  const [pendingFeedback, setPendingFeedback] = useState<Rating | null>(null)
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

  const handleFeedbackClick = (type: Rating) => {
    if (chatId && userQuery) {
      setPendingFeedback(type)
      setFeedbackText('')
    }
  }

  const handleSubmitFeedback = () => {
    if (!pendingFeedback || !chatId || !userQuery) return
    setRating(pendingFeedback)
    const text = feedbackText.trim()
    if (!text) {
      setPendingFeedback(null)
      setFeedbackText('')
      return
    }
    submitFeedback.mutate({
      chatId,
      userQuery,
      agentResponse: content,
      isPositiveFeedback: pendingFeedback === 'good',
      feedback: text,
    })
    setPendingFeedback(null)
    setFeedbackText('')
  }

  const handleModalClose = (open: boolean) => {
    if (!open) {
      setPendingFeedback(null)
      setFeedbackText('')
    }
  }

  const handleFork = async () => {
    if (!owner || !chatId || !messageId || forkChat.isPending) return
    try {
      const result = await forkChat.mutateAsync({ chatId, upToMessageId: messageId })
      if (result.failedFileCopies) {
        toast.warning(
          `Couldn't copy ${result.failedFileCopies} file${result.failedFileCopies === 1 ? '' : 's'} to the fork`
        )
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
      toast.error("Couldn't fork chat", {
        description:
          isApiClientError(error) && FORK_REFUSAL_STATUSES.has(error.status)
            ? error.message
            : undefined,
      })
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

  return (
    <>
      <div className='flex items-center gap-1'>
        {canCopyContent && (
          <CopyButton
            value={getClipboardContent}
            label='Copy message'
            size='md'
            className={BUTTON_CLASS}
          />
        )}
        {canSubmitFeedback && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type='button'
                variant='quiet'
                size='icon'
                aria-label='Rate response'
                className={BUTTON_CLASS}
              >
                {rating === 'bad' ? (
                  <ThumbsDown className={cn(ICON_CLASS, 'fill-current')} />
                ) : (
                  <ThumbsUp className={cn(ICON_CLASS, rating === 'good' && 'fill-current')} />
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='start' width='menu'>
              <MenuActionItems
                actions={RATING_OPTIONS.map((option) => ({
                  id: option.value,
                  label: option.label,
                  icon: option.icon,
                  onSelect: () => handleFeedbackClick(option.value),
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
            className={BUTTON_CLASS}
          >
            <Split className={cn(ICON_CLASS, 'rotate-90')} />
          </Button>
        )}
      </div>

      <ChipModal
        open={pendingFeedback !== null}
        onOpenChange={handleModalClose}
        srTitle='Share feedback'
      >
        <ChipModalHeader
          onClose={() => handleModalClose(false)}
          description={
            <ChipModalDescription>What could Sim have done better?</ChipModalDescription>
          }
        >
          Share feedback
        </ChipModalHeader>
        <ChipModalBody>
          <ChipModalField type='custom' title='Response quality'>
            {(aria) => (
              <ChipSwitch
                {...aria}
                options={RATING_OPTIONS}
                value={pendingFeedback ?? 'good'}
                onChange={setPendingFeedback}
              />
            )}
          </ChipModalField>
          <ChipModalField
            type='textarea'
            title='Details'
            value={feedbackText}
            onChange={setFeedbackText}
            rows={6}
            minHeight={140}
            resizable
          />
          {requestId && <ChipModalField type='copy' title='Request ID' value={requestId} />}
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => handleModalClose(false)}
          primaryAction={{ label: 'Send feedback', onClick: handleSubmitFeedback }}
        />
      </ChipModal>
    </>
  )
})
