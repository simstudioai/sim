'use client'

import { type ReactNode, useMemo, useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import dynamic from 'next/dynamic'
import { ApiClientError } from '@/lib/api/client/errors'
import { countLabel } from '@/lib/core/utils/count-label'
import {
  AGENT_STREAM_PROTOCOL_HEADER,
  AGENT_STREAM_PROTOCOL_V1,
  CHAT_OUTPUT_PROTOCOL_V1,
} from '@/lib/workflows/streaming/agent-stream-protocol'
import { VerifyEmailRequired } from '@/app/(auth)/components'
import {
  ChatErrorState,
  ChatHeader,
  ChatInput,
  ChatLoadingState,
  type ChatMessage,
  ChatMessageContainer,
  EmailAuth,
  PasswordAuth,
} from '@/app/(interfaces)/chat/components'
import {
  CHAT_ERROR_MESSAGES,
  CHAT_REFUSAL_MESSAGES,
  CHAT_REQUEST_TIMEOUT_MS,
} from '@/app/(interfaces)/chat/constants'
import { useChatStreaming } from '@/app/(interfaces)/chat/hooks'
import { readFileAsDataUrl } from '@/app/(interfaces)/chat/utils'
import { DesktopTitleBarLane } from '@/app/_shell/desktop-title-bar'
import { useDeployedChatConfig } from '@/hooks/queries/chats'
import { useMobileViewport } from '@/hooks/use-mobile-viewport'

/** Loaded only for a chat that requires SSO. */
const SSOAuth = dynamic(() => import('@/ee/sso/components/sso-auth'), { loading: () => null })

const logger = createLogger('ChatClient')

interface ChatRequestFile {
  name: string
  size: number
  type: string
  data: string
}

interface ChatRequestPayload {
  input: string
  conversationId: string
  files?: ChatRequestFile[]
}

interface ChatViewportProps {
  children: ReactNode
}

function ChatViewport({ children }: ChatViewportProps) {
  const ref = useRef<HTMLDivElement>(null)
  useMobileViewport({ ref })
  return (
    <div
      ref={ref}
      className='light desktop-title-bar-page fixed inset-0 z-[var(--z-dropdown)] flex flex-col bg-[var(--bg)] text-[var(--text-primary)] max-md:top-[var(--mobile-viewport-top,0px)] max-md:bottom-auto max-md:h-[var(--mobile-viewport-height,100dvh)] max-md:min-h-0!'
    >
      {children}
    </div>
  )
}

interface ChatClientProps {
  identifier: string
}

export default function ChatClient({ identifier }: ChatClientProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [conversationId] = useState(() => generateId())

  const { data: chatConfigResult, error: chatConfigError } = useDeployedChatConfig(identifier)

  const authRequired = chatConfigResult?.kind === 'auth' ? chatConfigResult.authType : null
  const chatConfig = chatConfigResult?.kind === 'config' ? chatConfigResult.config : null

  const welcomeMessage = chatConfig?.customizations?.welcomeMessage
  const welcomeChatMessage = useMemo<ChatMessage | null>(
    () =>
      welcomeMessage
        ? {
            id: 'welcome',
            content: welcomeMessage,
            type: 'assistant',
            timestamp: new Date(),
            isInitialMessage: true,
          }
        : null,
    [welcomeMessage]
  )
  const displayMessages: ChatMessage[] = welcomeChatMessage
    ? [welcomeChatMessage, ...messages]
    : messages

  const { isStreamingResponse, abortControllerRef, stopStreaming, handleStreamedResponse } =
    useChatStreaming()
  const isBusy = isLoading || isStreamingResponse

  /** Resolves to false when the server never took the message, so the visitor can resend it. */
  const handleSendMessage = async (
    messageToSend: string,
    files?: Array<{
      id: string
      name: string
      size: number
      type: string
      file: File
      dataUrl?: string
    }>
  ): Promise<boolean> => {
    if ((!messageToSend.trim() && (!files || files.length === 0)) || isLoading) return false

    const userMessage: ChatMessage = {
      id: generateId(),
      content: messageToSend,
      type: 'user',
      timestamp: new Date(),
      attachments: files?.map((file) => ({
        id: file.id,
        name: file.name,
        type: file.type,
        size: file.size,
        dataUrl: file.dataUrl || '',
      })),
    }

    setMessages((prev) => [...prev, userMessage])
    setIsLoading(true)

    // One AbortController for fetch + SSE body reads so Stop cancels server work too.
    const abortController = new AbortController()
    abortControllerRef.current = abortController
    const timeoutId = setTimeout(() => {
      abortController.abort(new DOMException('Chat request timed out', 'TimeoutError'))
    }, CHAT_REQUEST_TIMEOUT_MS)
    const showError = (text: string) => {
      setIsLoading(false)
      setMessages((prev) => [
        ...prev,
        {
          id: generateId(),
          content: '',
          notice: { kind: 'error', text },
          type: 'assistant',
          timestamp: new Date(),
        },
      ])
    }

    try {
      const payloadFiles =
        files && files.length > 0
          ? await Promise.all(
              files.map(async (file) => ({
                name: file.name,
                size: file.size,
                type: file.type,
                data: file.dataUrl || (await readFileAsDataUrl(file.file)),
              }))
            )
          : undefined

      /** An image sent before its preview loaded gets it here. */
      setMessages((prev) =>
        prev.map((message) =>
          message.id === userMessage.id
            ? {
                ...message,
                attachments: message.attachments?.map((attachment, index) =>
                  attachment.type.startsWith('image/')
                    ? { ...attachment, dataUrl: payloadFiles?.[index].data ?? '' }
                    : attachment
                ),
              }
            : message
        )
      )

      const payload: ChatRequestPayload = {
        input: messageToSend || `Sent ${countLabel(files?.length ?? 0, 'file')}`,
        conversationId,
        ...(payloadFiles ? { files: payloadFiles } : {}),
      }

      // boundary-raw-fetch: deployed chat endpoint returns an SSE stream consumed by handleStreamedResponse via response.body.getReader()
      const response = await fetch(`/api/chat/${identifier}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          [AGENT_STREAM_PROTOCOL_HEADER]: `${AGENT_STREAM_PROTOCOL_V1}, ${CHAT_OUTPUT_PROTOCOL_V1}`,
        },
        body: JSON.stringify(payload),
        credentials: 'same-origin',
        signal: abortController.signal,
      })

      clearTimeout(timeoutId)

      if (!response.ok) {
        logger.error('Chat request refused', { status: response.status })
        showError(CHAT_REFUSAL_MESSAGES[response.status] ?? CHAT_ERROR_MESSAGES.GENERIC_ERROR)
        return false
      }

      if (!response.body) {
        throw new Error('Response body is missing')
      }

      await handleStreamedResponse(response, setMessages, setIsLoading, {
        outputConfigs: chatConfig?.outputConfigs,
        abortController,
      })
      return true
    } catch (error) {
      clearTimeout(timeoutId)

      if (error instanceof Error && error.name === 'AbortError') {
        logger.info('Request aborted by user')
        setIsLoading(false)
        return true
      }

      logger.error('Send failed', { errorName: toError(error).name })
      /** `fetch` rejects with a TypeError when the connection fails. */
      showError(
        error instanceof TypeError
          ? CHAT_ERROR_MESSAGES.CONNECTION_FAILED
          : CHAT_ERROR_MESSAGES.GENERIC_ERROR
      )
      return false
    }
  }

  if (chatConfigError && !chatConfigResult) {
    const status = chatConfigError instanceof ApiClientError ? chatConfigError.status : undefined
    logger.error('Chat config load failed', { status, errorName: toError(chatConfigError).name })
    const refusal = status === undefined ? undefined : CHAT_REFUSAL_MESSAGES[status]
    return <ChatErrorState error={refusal ?? CHAT_ERROR_MESSAGES.CHAT_UNAVAILABLE} />
  }

  if (chatConfigResult?.kind === 'verify_email') {
    return <VerifyEmailRequired {...chatConfigResult.step} returnTo={`/chat/${identifier}`} />
  }

  if (authRequired) {
    if (authRequired === 'password') {
      return <PasswordAuth identifier={identifier} />
    }
    if (authRequired === 'email') {
      return <EmailAuth identifier={identifier} />
    }
    if (authRequired === 'sso') {
      return <SSOAuth identifier={identifier} />
    }
  }

  if (!chatConfig) {
    return <ChatLoadingState />
  }

  const chatTitle = chatConfig.customizations?.headerText || chatConfig.title || 'Chat'

  return (
    <ChatViewport>
      <DesktopTitleBarLane />
      <ChatHeader
        title={chatTitle}
        imageUrl={chatConfig.customizations?.imageUrl || chatConfig.customizations?.logoUrl}
      />

      <main className='flex min-h-0 flex-1 flex-col'>
        <ChatMessageContainer
          messages={displayMessages}
          isReplying={isBusy}
          isLoading={isLoading}
          name={chatTitle}
          description={chatConfig.description}
        />

        <div className='relative shrink-0 md:p-4 md:pb-6'>
          <div className='relative mx-auto max-w-thread'>
            <ChatInput
              onSubmit={handleSendMessage}
              isBusy={isBusy}
              onStopStreaming={() => stopStreaming(setMessages)}
            />
          </div>
        </div>
      </main>
    </ChatViewport>
  )
}
