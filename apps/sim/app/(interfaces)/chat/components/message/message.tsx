'use client'

import { memo } from 'react'
import { cn, CopyButton, FieldError } from '@sim/emcn'
import { CircleStop } from '@sim/emcn/icons'
import { AgentStreamThinkingChrome } from '@/components/agent-stream/agent-stream-chrome'
import type { AgentStreamToolCall } from '@/components/agent-stream/tool-call-lifecycle'
import { ChatMarkdown } from '@/components/chat/chat-markdown'
import {
  type ChatMessageAttachment,
  ChatMessageAttachments,
} from '@/components/chat/chat-message-attachments'
import { THREAD_USER_BUBBLE_CLASS, USER_MESSAGE_TEXT_CLASS } from '@/components/chat/thread-classes'
import {
  ChatFileDownload,
  ChatFileDownloadAll,
} from '@/app/(interfaces)/chat/components/message/components/file-download'
import { ChatToolActivity } from '@/app/(interfaces)/chat/components/message/components/tool-activity'

interface ChatAttachment {
  id: string
  name: string
  type: string
  dataUrl: string
  size?: number
}

export interface ChatFile {
  id: string
  name: string
  url: string
  key: string
  size: number
  type: string
  context?: string
  base64?: string
}

/** Chat surface tool chip — the shared lifecycle chip plus its block id. */
export interface ChatToolCall extends AgentStreamToolCall {
  blockId: string
  displayName: string
}

/** A line about a reply: that the visitor stopped it, or that it failed or broke off. */
export interface ChatNotice {
  kind: 'stopped' | 'error'
  text: string
}

export interface ChatMessage {
  id: string
  content: string
  type: 'user' | 'assistant'
  timestamp: Date
  isInitialMessage?: boolean
  isStreaming?: boolean
  /** Model thinking text (agent-events-v1). Chrome only when non-empty. */
  thinking?: string
  /** True while thinking deltas are still arriving (before first answer chunk / final). */
  isThinkingStreaming?: boolean
  /** Tool lifecycle chips (name + status only). Chrome only when non-empty. */
  toolCalls?: ChatToolCall[]
  /** True while any tool chip is still `running`. */
  isToolStreaming?: boolean
  attachments?: ChatAttachment[]
  files?: ChatFile[]
  /** Said about the reply, such as that it was stopped or cut off; never part of its text. */
  notice?: ChatNotice
}

function hasMessageContent({ content }: ChatMessage): boolean {
  return Boolean(content.trim())
}

/** Whether a message shows anything yet; a reply that has only just started doesn't. */
export function isMessageVisible(message: ChatMessage): boolean {
  return Boolean(
    message.type === 'user' ||
    hasMessageContent(message) ||
    message.files?.length ||
    message.thinking ||
    message.toolCalls?.length ||
    message.notice
  )
}

function toMessageAttachments(attachments: ChatAttachment[]): ChatMessageAttachment[] {
  return attachments.map((attachment) => {
    const dataUrl = attachment.dataUrl?.trim()
    const supportsPreview =
      dataUrl?.startsWith('data:') &&
      (attachment.type.startsWith('image/') || attachment.type.startsWith('video/'))
    return {
      id: attachment.id,
      filename: attachment.name,
      media_type: attachment.type,
      size: attachment.size ?? 0,
      ...(supportsPreview ? { previewUrl: dataUrl } : {}),
    }
  })
}

interface ClientChatMessageProps {
  message: ChatMessage
}

export const ClientChatMessage = memo(function ClientChatMessage({
  message,
}: ClientChatMessageProps) {
  const thinking = message.thinking || null
  const toolCalls = message.toolCalls?.length ? message.toolCalls : null
  const hasContent = hasMessageContent(message)

  if (!isMessageVisible(message)) return null

  if (message.type === 'user') {
    return (
      <div className={cn('group/user flex flex-col items-end gap-2', !hasContent && 'pb-6')}>
        {message.attachments && (
          <ChatMessageAttachments
            attachments={toMessageAttachments(message.attachments)}
            className='max-w-message'
          />
        )}
        {hasContent && (
          <>
            <div className={THREAD_USER_BUBBLE_CLASS}>
              <div className={USER_MESSAGE_TEXT_CLASS}>{message.content}</div>
            </div>
            {/* Copy sits in the turn gap: the 8px gap and its 16px lane are the space a reply leaves. */}
            <div className='flex h-4 items-center opacity-0 transition-opacity group-hover/user:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100'>
              <CopyButton
                value={message.content}
                label='Copy message'
                size='md'
                className='pointer-coarse:size-11'
              />
            </div>
          </>
        )}
      </div>
    )
  }

  const files = message.files ?? []
  const showsActions = !message.isStreaming && !message.isInitialMessage

  return (
    <div className='flex flex-col space-y-3 pb-6'>
      <div>
        {thinking && (
          <AgentStreamThinkingChrome
            thinking={thinking}
            isStreaming={message.isThinkingStreaming}
          />
        )}
        {toolCalls && (
          <div className='mb-3'>
            <ChatToolActivity
              toolCalls={toolCalls}
              isStreaming={Boolean(message.isToolStreaming)}
            />
          </div>
        )}
        {hasContent && (
          <div className='min-w-0 text-sm [overflow-wrap:anywhere]'>
            <ChatMarkdown content={message.content} isStreaming={message.isStreaming} />
          </div>
        )}
        {message.notice?.kind === 'stopped' ? (
          <div role='status' className={cn('flex items-center gap-2', hasContent && 'mt-3')}>
            <CircleStop className='size-4 shrink-0 text-[var(--text-icon)]' />
            <span className='text-sm text-[var(--text-muted)]'>{message.notice.text}</span>
          </div>
        ) : (
          <FieldError className={cn(hasContent && 'mt-3')}>{message.notice?.text}</FieldError>
        )}
      </div>
      {files.length > 0 && (
        <div className='flex flex-wrap gap-2'>
          {files.map((file) => (
            <ChatFileDownload key={file.id} file={file} />
          ))}
        </div>
      )}
      {showsActions && (hasContent || files.length > 1) && (
        <div className='flex items-start gap-1'>
          {hasContent && (
            <CopyButton
              value={message.content}
              label='Copy response'
              size='md'
              edge='start'
              className='pointer-coarse:size-11'
            />
          )}
          {files.length > 1 && <ChatFileDownloadAll files={files} />}
        </div>
      )}
    </div>
  )
})
