'use client'

import { memo, useState } from 'react'
import { Button, Check, cn, Duplicate, Tooltip } from '@sim/emcn'
import {
  AgentStreamThinkingChrome,
  AgentStreamToolCallsChrome,
} from '@/components/agent-stream/agent-stream-chrome'
import type { AgentStreamToolCall } from '@/components/agent-stream/tool-call-lifecycle'
import {
  ChatFileDownload,
  ChatFileDownloadAll,
} from '@/app/(interfaces)/chat/components/message/components/file-download'
import MarkdownRenderer from '@/app/(interfaces)/chat/components/message/components/markdown-renderer'
import { ChatMessageAttachments } from '@/app/workspace/[workspaceId]/home/components/chat-message-attachments'
import type { ChatMessageAttachment } from '@/app/workspace/[workspaceId]/home/types'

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

export interface ChatMessage {
  id: string
  content: string | Record<string, unknown>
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
  notice?: string
}

function hasMessageContent({ content }: ChatMessage): boolean {
  return Boolean(typeof content === 'string' ? content.trim() : content)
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
  const [isCopied, setIsCopied] = useState(false)

  const isJsonObject = typeof message.content === 'object' && message.content !== null

  // Answer text is streamed separately from thinking / tool lifecycle events.
  const cleanTextContent = message.content
  const hasThinking = typeof message.thinking === 'string' && message.thinking.length > 0
  const hasToolCalls = Array.isArray(message.toolCalls) && message.toolCalls.length > 0
  const hasContent = hasMessageContent(message)

  if (!isMessageVisible(message)) return null

  const content =
    message.type === 'user' ? (
      <div className='py-5 md:px-4' data-message-id={message.id}>
        <div className='mx-auto max-w-3xl'>
          {message.attachments && (
            <ChatMessageAttachments
              attachments={toMessageAttachments(message.attachments)}
              className='mb-2'
            />
          )}

          {hasContent && (
            <div className='flex justify-end'>
              <div className='max-w-[90%] min-w-0 rounded-3xl bg-[var(--surface-3)] px-4 py-3 md:max-w-[80%]'>
                <div className='text-base leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap text-[var(--text-primary)]'>
                  {isJsonObject ? (
                    <pre className='overflow-x-auto'>
                      {JSON.stringify(message.content, null, 2)}
                    </pre>
                  ) : (
                    <span>{message.content as string}</span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    ) : (
      <div className='pt-5 pb-2 md:px-4' data-message-id={message.id}>
        <div className='mx-auto max-w-3xl'>
          <div className='flex flex-col space-y-3'>
            <div>
              {hasThinking && (
                <AgentStreamThinkingChrome
                  thinking={message.thinking!}
                  isStreaming={message.isThinkingStreaming}
                />
              )}
              {hasToolCalls && (
                <AgentStreamToolCallsChrome
                  toolCalls={message.toolCalls!}
                  isStreaming={message.isToolStreaming}
                />
              )}
              {hasContent && (
                <div className='min-w-0 text-base [overflow-wrap:anywhere]'>
                  {isJsonObject ? (
                    <pre className='overflow-x-auto text-[var(--text-primary)]'>
                      {JSON.stringify(cleanTextContent, null, 2)}
                    </pre>
                  ) : (
                    <MarkdownRenderer content={cleanTextContent as string} />
                  )}
                </div>
              )}
              {message.notice && (
                <p
                  role='alert'
                  className={cn('text-sm text-[var(--text-muted)]', hasContent && 'mt-3')}
                >
                  {message.notice}
                </p>
              )}
            </div>
            {message.files && message.files.length > 0 && (
              <div className='flex flex-wrap gap-2'>
                {message.files.map((file) => (
                  <ChatFileDownload key={file.id} file={file} />
                ))}
              </div>
            )}
            {message.type === 'assistant' && !isJsonObject && !message.isInitialMessage && (
              <div className='flex items-center justify-start space-x-2'>
                {!message.isStreaming && hasContent && (
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <Button
                        aria-label={isCopied ? 'Copied' : 'Copy to clipboard'}
                        variant='ghost-secondary'
                        className='p-0'
                        onClick={() => {
                          const contentToCopy =
                            typeof cleanTextContent === 'string'
                              ? cleanTextContent
                              : JSON.stringify(cleanTextContent, null, 2)
                          navigator.clipboard.writeText(contentToCopy)
                          setIsCopied(true)
                          setTimeout(() => setIsCopied(false), 2000)
                        }}
                      >
                        {isCopied ? <Check className='size-3' /> : <Duplicate className='size-3' />}
                      </Button>
                    </Tooltip.Trigger>
                    <Tooltip.Content side='top' align='center' sideOffset={5}>
                      {isCopied ? 'Copied' : 'Copy to clipboard'}
                    </Tooltip.Content>
                  </Tooltip.Root>
                )}
                {!message.isStreaming && message.files && (
                  <ChatFileDownloadAll files={message.files} />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    )

  return <>{content}</>
})
