import { Button } from '@sim/emcn/button'
import { CopyButton } from '@sim/emcn/button/copy-button'
import { TaggedText } from '@sim/emcn-platform/composer-input/marked-text'
import { MessageBubble } from '@sim/emcn-platform/message-bubble'
import styles from '@/app/(product)/_components/chat/message/message.module.css'
import { MessageTime } from '@/app/(product)/_components/chat/message/message-time'
import { PageContext } from '@/app/(product)/_components/chat/message/page-context'
import { MessageAttachments } from '@/app/(product)/_components/composer/message-attachments'
import { promptTags } from '@/app/(product)/_components/composer/reference-text'
import { useChatHandlers } from '@/app/(product)/_components/session/chat-runtime'
import type { PlatformTurn } from '@/app/(product)/_lib/data/models/chat'

const DELIVERY_LABELS = {
  sending: 'Sending',
  waiting: 'Sends after this response',
  failed: 'Not delivered',
} as const

interface UserMessageProps {
  turn: Extract<PlatformTurn, { role: 'user' }>
}

/**
 * A sent message (L505): the bubble wraps at a readable width, its references set as the composer
 * set them, with its attachments wrapping above it and its time and copy beneath.
 */
export function UserMessage({ turn }: UserMessageProps) {
  const { retryMessage, dismissMessage } = useChatHandlers()
  const tagged = promptTags(turn.prompt)
  const pages = turn.prompt.attachments.flatMap((item) =>
    item.context?.kind === 'browser_page' && item.context.snapshot
      ? [{ id: item.id, label: item.name, snapshot: item.context.snapshot }]
      : []
  )
  const attachments = pages.length
    ? tagged.attachments.filter((item) => item.context?.kind !== 'browser_page')
    : tagged.attachments
  return (
    <div className={styles.user}>
      {pages.map((page) => (
        <PageContext key={page.id} snapshot={page.snapshot} label={page.label} />
      ))}
      <MessageAttachments items={attachments} layout='list' />
      {turn.prompt.text && (
        <MessageBubble>
          <span data-chat-find=''>
            <TaggedText text={tagged.text} marks={tagged.marks} />
          </span>
        </MessageBubble>
      )}
      {turn.delivery && (
        <div className={styles.userActions} role='status'>
          <span className={styles.time}>{DELIVERY_LABELS[turn.delivery]}</span>
          {turn.delivery === 'failed' && retryMessage && (
            <Button size='sm' onClick={() => retryMessage(turn.id)}>
              Retry
            </Button>
          )}
          {turn.delivery === 'failed' && dismissMessage && (
            <Button size='sm' onClick={() => dismissMessage(turn.id)}>
              Dismiss
            </Button>
          )}
        </div>
      )}
      <div className={styles.userFooter}>
        {turn.sentAt !== undefined && <MessageTime sentAt={turn.sentAt} timeZone={turn.timeZone} />}
        <CopyButton label='Copy message' text={turn.prompt.text} />
      </div>
    </div>
  )
}
