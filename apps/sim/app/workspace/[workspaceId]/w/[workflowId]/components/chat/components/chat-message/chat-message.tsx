import { cn } from '@sim/emcn'
import { ChatMarkdown } from '@/components/chat/chat-markdown'
import {
  type ChatMessageAttachment,
  ChatMessageAttachments,
} from '@/components/chat/chat-message-attachments'
import { THREAD_USER_BUBBLE_CLASS, USER_MESSAGE_TEXT_CLASS } from '@/components/chat/thread-classes'
import { WorkingIndicator } from '@/components/chat/working-indicator'
import { useThrottledValue } from '@/hooks/use-throttled-value'

interface ChatMessageProps {
  message: {
    content: string
    type: 'user' | 'workflow'
    isStreaming?: boolean
    attachments?: ChatMessageAttachment[]
  }
}

/**
 * A run chat message: the sent message in the thread's right-aligned bubble, or the workflow's
 * reply as markdown, as the deployed chat shows it.
 */
export function ChatMessage({ message }: ChatMessageProps) {
  const reply = useThrottledValue(message.content)

  if (message.type === 'user') {
    return (
      <div className='flex flex-col items-end gap-2'>
        {message.attachments && message.attachments.length > 0 && (
          <ChatMessageAttachments
            attachments={message.attachments}
            align='end'
            className='max-w-[80%]'
          />
        )}
        {message.content && (
          <div className={cn(THREAD_USER_BUBBLE_CLASS, 'max-w-[80%]')}>
            <div className={USER_MESSAGE_TEXT_CLASS}>{message.content}</div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className='min-w-0 text-sm [overflow-wrap:anywhere]'>
      {reply && <ChatMarkdown content={reply} isStreaming={message.isStreaming} />}
      {message.isStreaming && !reply && <WorkingIndicator />}
    </div>
  )
}
