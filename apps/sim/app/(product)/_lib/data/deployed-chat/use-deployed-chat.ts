'use client'

import { useState } from 'react'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import type { DeployedChatConfig } from '@/lib/api/contracts/chats'
import { resolveFileType } from '@/lib/uploads/utils/file'
import {
  AGENT_STREAM_PROTOCOL_HEADER,
  AGENT_STREAM_PROTOCOL_V1,
  CHAT_OUTPUT_PROTOCOL_V1,
} from '@/lib/workflows/streaming/agent-stream-protocol'
import {
  CHAT_ERROR_MESSAGES,
  CHAT_REFUSAL_MESSAGES,
  CHAT_REQUEST_TIMEOUT_MS,
  CHAT_STOPPED_NOTICE,
} from '@/app/(product)/_lib/data/deployed-chat/constants'
import { deployedChatTurns } from '@/app/(product)/_lib/data/deployed-chat/turns'
import type { DeployedChatMessage } from '@/app/(product)/_lib/data/deployed-chat/types'
import {
  type DeployedChatDraft,
  useChatDraft,
} from '@/app/(product)/_lib/data/deployed-chat/use-chat-draft'
import { useChatStreaming } from '@/app/(product)/_lib/data/deployed-chat/use-chat-streaming'
import type { ChatRuntime } from '@/app/(product)/_lib/data/models/chat'
import type { ChatAttachment, ComposerDraft } from '@/app/(product)/_lib/data/models/composer'
import { type DeployedChatConfigResult, useDeployedChatConfig } from '@/hooks/queries/chats'

const logger = createLogger('DeployedChat')

/** A visitor approves nothing. One object, so a settled reply is not redrawn with every chunk. */
const NO_APPROVALS: ChatRuntime['approvals'] = {
  outstanding: [],
  submitted: [],
  rememberable: false,
}

/** A deployed chat before anyone can talk to it: still being read, behind its gate, or gone. */
export type DeployedChatAccess =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | {
      status: 'gated'
      authType: Extract<DeployedChatConfigResult, { kind: 'auth' }>['authType']
    }
  | { status: 'ready'; config: DeployedChatConfig }

export function useDeployedChatAccess(identifier: string): DeployedChatAccess {
  const { data, isError } = useDeployedChatConfig(identifier)
  if (data?.kind === 'config') return { status: 'ready', config: data.config }
  if (data?.kind === 'auth') return { status: 'gated', authType: data.authType }
  return { status: isError ? 'unavailable' : 'loading' }
}

/** A file as the chat endpoint takes it, read into the request. */
function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

async function requestFiles(attachments: readonly ChatAttachment[]) {
  const files = attachments.flatMap(({ file }) => file ?? [])
  if (!files.length) return undefined
  return Promise.all(
    files.map(async (file) => ({
      name: file.name,
      size: file.size,
      type: resolveFileType(file),
      data: await readAsDataUrl(file),
    }))
  )
}

/** Whose chat it is, by the name and logo its owner gave it. */
export interface DeployedChatOwner {
  name: string
  logo?: string
}

interface DeployedChat {
  owner: DeployedChatOwner
  runtime: ChatRuntime
  draft: DeployedChatDraft
}

/** Drives a deployed chat: one conversation with the workflow behind it, kept only on this page. */
export function useDeployedChat(identifier: string, config: DeployedChatConfig): DeployedChat {
  const [messages, setMessages] = useState<DeployedChatMessage[]>([])
  const [waiting, setWaiting] = useState(false)
  const [conversationId] = useState(generateId)
  const draft = useChatDraft()
  const { isStreamingResponse, abortControllerRef, stopStreaming, handleStreamedResponse } =
    useChatStreaming()
  const busy = waiting || isStreamingResponse

  function endWithNotice(notice: string) {
    setWaiting(false)
    setMessages((previous) => [
      ...previous,
      { id: generateId(), content: '', notice, type: 'assistant', timestamp: new Date() },
    ])
  }

  /** Resolves to false when the server never took the message, so the visitor can send it again. */
  async function deliver({ text, attachments }: ComposerDraft): Promise<boolean> {
    setMessages((previous) => [
      ...previous,
      { id: generateId(), content: text, type: 'user', timestamp: new Date(), attachments },
    ])
    setWaiting(true)

    const abortController = new AbortController()
    abortControllerRef.current = abortController
    const timeout = setTimeout(
      () => abortController.abort(new DOMException('Chat request timed out', 'TimeoutError')),
      CHAT_REQUEST_TIMEOUT_MS
    )
    try {
      const files = await requestFiles(attachments)
      // boundary-raw-fetch: deployed chat endpoint returns an SSE stream consumed by handleStreamedResponse via response.body.getReader()
      const response = await fetch(`/api/chat/${identifier}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          [AGENT_STREAM_PROTOCOL_HEADER]: `${AGENT_STREAM_PROTOCOL_V1}, ${CHAT_OUTPUT_PROTOCOL_V1}`,
        },
        body: JSON.stringify({
          input: text || `Sent ${attachments.length} file(s)`,
          conversationId,
          files,
        }),
        credentials: 'same-origin',
        signal: abortController.signal,
      })
      clearTimeout(timeout)
      if (!response.ok) {
        logger.error('Chat request refused', { status: response.status })
        endWithNotice(CHAT_REFUSAL_MESSAGES[response.status] ?? CHAT_ERROR_MESSAGES.GENERIC_ERROR)
        return false
      }
      if (!response.body) throw new Error('Response body is missing')
      await handleStreamedResponse(response, setMessages, setWaiting, {
        outputConfigs: config.outputConfigs,
        abortController,
      })
      return true
    } catch (error) {
      clearTimeout(timeout)
      if (error instanceof Error && error.name === 'AbortError') {
        endWithNotice(CHAT_STOPPED_NOTICE)
        return true
      }
      logger.error('Failed to send a chat message', { error })
      // `fetch` rejects with a TypeError when the connection fails.
      endWithNotice(
        error instanceof TypeError
          ? CHAT_ERROR_MESSAGES.CONNECTION_FAILED
          : CHAT_ERROR_MESSAGES.GENERIC_ERROR
      )
      return false
    }
  }

  function send(message: ComposerDraft): false | undefined {
    if (busy) return false
    void deliver(message).then((taken) => {
      if (!taken) draft.putBack(message)
    })
    return undefined
  }

  const { headerText, imageUrl, logoUrl, welcomeMessage } = config.customizations ?? {}
  return {
    owner: { name: headerText || config.title, logo: imageUrl || logoUrl },
    draft,
    runtime: {
      title: config.title,
      status: busy ? 'sending' : 'idle',
      turns: deployedChatTurns({
        welcome: welcomeMessage || config.description,
        messages,
        waiting,
      }),
      send,
      sendText: (text) => {
        send({ text, attachments: [] })
      },
      stop: () => stopStreaming(setMessages),
      approvals: NO_APPROVALS,
      registerApproval: () => () => {},
      decideTools: async () => 'ok',
      embedded: { returnTo: `/chat/${identifier}`, opensOutside: true },
    },
  }
}
