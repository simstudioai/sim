'use client'

import { type ReactNode, type RefObject, useCallback, useMemo, useRef, useState } from 'react'
import { usePrefersReducedMotion } from '@sim/emcn'
import { createLogger } from '@sim/logger'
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

const NEAR_BOTTOM_THRESHOLD_PX = 100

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
  const prefersReducedMotion = usePrefersReducedMotion()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const messagesContainerRef = useRef<HTMLDivElement>(null)
  const [conversationId] = useState(() => generateId())

  const [showScrollButton, setShowScrollButton] = useState(false)
  /** ChatGPT-style: follow new tokens only while the viewport is near the bottom. */
  const stickToBottomRef = useRef(true)
  const ignoreScrollRef = useRef(false)
  /** The sent message still waiting to be pinned; the reply's first scroll cancels the pin. */
  const pendingPinRef = useRef<string | null>(null)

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

  /**
   * ChatGPT-style scroll. Without `force`, no-ops when the user has scrolled away.
   * With `force` (jump button), re-pins to bottom.
   */
  const scrollToBottom = (options?: { behavior?: ScrollBehavior; force?: boolean }) => {
    const behavior = prefersReducedMotion ? 'auto' : (options?.behavior ?? 'smooth')
    const force = options?.force === true
    if (!force && !stickToBottomRef.current) return
    if (!messagesEndRef.current) return

    if (force) {
      stickToBottomRef.current = true
      setShowScrollButton(false)
    }

    ignoreScrollRef.current = true
    messagesEndRef.current.scrollIntoView({ behavior })
    window.setTimeout(
      () => {
        ignoreScrollRef.current = false
      },
      behavior === 'smooth' ? 400 : 50
    )
  }

  const scrollToMessage = (messageId: string) => {
    const messageElement = document.querySelector(`[data-message-id="${messageId}"]`)
    if (!messageElement || !messagesContainerRef.current) return

    const container = messagesContainerRef.current
    const containerRect = container.getBoundingClientRect()
    const messageRect = messageElement.getBoundingClientRect()

    container.scrollTo({
      top: container.scrollTop + messageRect.top - containerRect.top,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    })
  }

  /**
   * Attaches on mount via a ref callback rather than an effect: the container
   * renders only after the auth/loading early returns, so an effect would need
   * unrelated render values as a stand-in for "the node exists yet".
   */
  const attachMessagesContainer = useCallback((node: HTMLDivElement | null) => {
    messagesContainerRef.current = node
    if (!node) return

    const handleScroll = () => {
      if (ignoreScrollRef.current) return
      const { scrollTop, scrollHeight, clientHeight } = node
      const distanceFromBottom = scrollHeight - scrollTop - clientHeight
      const nearBottom = distanceFromBottom <= NEAR_BOTTOM_THRESHOLD_PX
      stickToBottomRef.current = nearBottom
      setShowScrollButton(!nearBottom)
    }

    node.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      node.removeEventListener('scroll', handleScroll)
      messagesContainerRef.current = null
    }
  }, [])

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

    logger.info('Sending message:', {
      messageToSend,
      conversationId,
      filesCount: files?.length,
    })

    stickToBottomRef.current = true
    setShowScrollButton(false)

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

    pendingPinRef.current = userMessage.id
    setTimeout(() => {
      if (pendingPinRef.current !== userMessage.id) return
      pendingPinRef.current = null
      scrollToMessage(userMessage.id)
    }, 100)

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

      logger.info('API payload:', {
        ...payload,
        files: payload.files ? `${payload.files.length} files` : undefined,
      })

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

      await handleStreamedResponse(
        response,
        setMessages,
        setIsLoading,
        () => {
          pendingPinRef.current = null
          scrollToBottom({ behavior: 'auto' })
        },
        {
          outputConfigs: chatConfig?.outputConfigs,
          abortController,
        }
      )
      return true
    } catch (error) {
      clearTimeout(timeoutId)

      if (error instanceof Error && error.name === 'AbortError') {
        logger.info('Request aborted by user')
        setIsLoading(false)
        return true
      }

      logger.error('Error sending message:', error)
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
    logger.error('Error fetching chat config:', chatConfigError)
    const refusal =
      chatConfigError instanceof ApiClientError
        ? CHAT_REFUSAL_MESSAGES[chatConfigError.status]
        : undefined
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

  return (
    <ChatViewport>
      <DesktopTitleBarLane />
      <ChatHeader chatConfig={chatConfig} />

      <ChatMessageContainer
        messages={displayMessages}
        isLoading={isLoading}
        showScrollButton={showScrollButton}
        messagesContainerRef={attachMessagesContainer}
        messagesEndRef={messagesEndRef as RefObject<HTMLDivElement>}
        scrollToBottom={() => scrollToBottom({ force: true })}
        chatConfig={chatConfig}
      />

      <div className='relative shrink-0 md:p-4 md:pb-6'>
        <div className='relative mx-auto max-w-thread'>
          <ChatInput
            onSubmit={handleSendMessage}
            isBusy={isLoading || isStreamingResponse}
            onStopStreaming={() => stopStreaming(setMessages)}
          />
        </div>
      </div>
    </ChatViewport>
  )
}
