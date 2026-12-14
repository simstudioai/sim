'use client'

import { memo, useState } from 'react'
import { Button, Check, cn, Duplicate, handleKeyboardActivation, Tooltip } from '@sim/emcn-legacy'
import { File as FileIcon, FileText, ImageUp as ImageIcon } from '@sim/emcn-legacy/icons'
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

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
} as const

/**
 * Escapes HTML entities so untrusted strings are safe to interpolate into markup.
 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] || c)
}

/**
 * Opens an image attachment preview in a new tab via a blob URL,
 * escaping the user-controlled filename and data URL to prevent XSS.
 */
function openAttachmentPreview(name: string, dataUrl: string): void {
  const safeName = escapeHtml(name)
  const safeUrl = escapeHtml(dataUrl)
  const html = `
    <!DOCTYPE html>
    <html>
      <head>
        <title>${safeName}</title>
        <style>
          body { margin: 0; display: flex; justify-content: center; align-items: center; min-height: 100vh; background: #000; }
          img { max-width: 100%; max-height: 100vh; object-fit: contain; }
        </style>
      </head>
      <body>
        <img src="${safeUrl}" alt="${safeName}" />
      </body>
    </html>
  `
  const blob = new Blob([html], { type: 'text/html' })
  const blobUrl = URL.createObjectURL(blob)
  window.open(blobUrl, '_blank', 'noopener,noreferrer')
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000)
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
          {message.attachments && message.attachments.length > 0 && (
            <div className='mb-2 flex justify-end'>
              <div className='flex flex-wrap gap-2'>
                {message.attachments.map((attachment) => {
                  const isImage = attachment.type.startsWith('image/')
                  const getFileIcon = (type: string) => {
                    if (type.includes('pdf'))
                      return <FileText className='size-5 text-[var(--text-muted)] md:size-6' />
                    if (type.startsWith('image/'))
                      return <ImageIcon className='size-5 text-[var(--text-muted)] md:size-6' />
                    if (type.includes('text') || type.includes('json'))
                      return <FileText className='size-5 text-[var(--text-muted)] md:size-6' />
                    return <FileIcon className='size-5 text-[var(--text-muted)] md:size-6' />
                  }
                  const formatFileSize = (bytes?: number) => {
                    if (!bytes || bytes === 0) return ''
                    const k = 1024
                    const sizes = ['B', 'KB', 'MB', 'GB']
                    const i = Math.floor(Math.log(bytes) / Math.log(k))
                    return `${Math.round((bytes / k ** i) * 10) / 10} ${sizes[i]}`
                  }

                  const isInteractive =
                    !!attachment.dataUrl?.trim() && attachment.dataUrl.startsWith('data:')

                  const handleOpenPreview = () => {
                    const validDataUrl = attachment.dataUrl?.trim()
                    if (!validDataUrl?.startsWith('data:')) return
                    openAttachmentPreview(attachment.name, validDataUrl)
                  }

                  return (
                    <div
                      key={attachment.id}
                      role={isInteractive ? 'button' : undefined}
                      aria-disabled={!isInteractive}
                      tabIndex={isInteractive ? 0 : undefined}
                      className={cn(
                        'relative overflow-hidden rounded-2xl border border-[var(--border-1)] bg-[var(--surface-2)]',
                        isInteractive && 'cursor-pointer',
                        isImage
                          ? 'size-16 md:size-20'
                          : 'flex h-16 min-w-[140px] max-w-[220px] items-center gap-2 px-3 md:h-20 md:min-w-[160px] md:max-w-[240px]'
                      )}
                      onClick={(e) => {
                        if (!isInteractive) return
                        e.preventDefault()
                        e.stopPropagation()
                        handleOpenPreview()
                      }}
                      onKeyDown={(e) => {
                        if (!isInteractive) return
                        handleKeyboardActivation(e, handleOpenPreview, { stopPropagation: true })
                      }}
                    >
                      {isImage &&
                      attachment.dataUrl?.trim() &&
                      attachment.dataUrl.startsWith('data:') ? (
                        <img
                          src={attachment.dataUrl}
                          alt={attachment.name}
                          className='size-full object-cover'
                        />
                      ) : (
                        <>
                          <div className='flex size-10 shrink-0 items-center justify-center rounded bg-[var(--surface-3)] md:size-12'>
                            {getFileIcon(attachment.type)}
                          </div>
                          <div className='min-w-0 flex-1'>
                            <div className='truncate text-[var(--text-primary)] text-xs md:text-sm'>
                              {attachment.name}
                            </div>
                            {attachment.size && (
                              <div className='text-[var(--text-muted)] text-micro md:text-xs'>
                                {formatFileSize(attachment.size)}
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {hasContent && (
            <div className='flex justify-end'>
              <div className='min-w-0 max-w-[90%] rounded-3xl bg-[var(--surface-3)] px-4 py-3 md:max-w-[80%]'>
                <div className='whitespace-pre-wrap text-[var(--text-primary)] text-base leading-relaxed [overflow-wrap:anywhere]'>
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
                  className={cn('text-[var(--text-muted)] text-sm', hasContent && 'mt-3')}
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
