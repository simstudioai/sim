'use client'

import { useEffect, useEffectEvent } from 'react'
import { MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import {
  addMothershipContexts,
  MOTHERSHIP_SEND_MESSAGE_EVENT,
  type MothershipSendMessageDetail,
} from '@/lib/mothership/events'
import { sendPayload } from '@/app/workspace/[workspaceId]/home/hooks/send-queue-policy'
import type { useChat } from '@/app/workspace/[workspaceId]/home/hooks/use-chat'
import { useChatErrorToast } from '@/app/workspace/[workspaceId]/home/hooks/use-chat-error-toast'
import type { ChatRequestMode, SendPayload } from '@/app/workspace/[workspaceId]/home/types'
import {
  type MothershipChatOwner,
  useMarkMothershipChatRead,
} from '@/hooks/queries/mothership-chats'
import type { ChatContext } from '@/stores/panel'

interface ChatSurfaceLifecycleOptions {
  chat: Pick<ReturnType<typeof useChat>, 'resolvedChatId' | 'isSending' | 'error' | 'sendMessage'>
  owner: MothershipChatOwner
  /** This conversation is the one on screen; one mounted out of view marks nothing read. */
  active?: boolean
  /**
   * This surface takes the one-shot handoff another surface left for the next new chat. Only a
   * fresh, visible chat does: a handoff always targets a new chat.
   */
  receivesHandoff: boolean
  /** Only a handoff asked for in this mode is taken; without one, any handoff for the owner is. */
  handoffMode?: ChatRequestMode
  /**
   * The surface's own send settings (its mode, its search level), which a handed-off send takes
   * over whatever the handoff recorded: the send runs the way this surface runs.
   */
  sendDefaults?: Omit<SendPayload, 'content' | 'fileAttachments' | 'contexts'>
  /**
   * Takes live sends other surfaces dispatch while this chat is mounted (the terminal's and a
   * log's "Fix in chat"), claiming each so its producer skips its navigate-and-store fallback.
   */
  receivesSendEvents?: boolean
  /** Runs before a handed-off send goes out, as before any send from this surface. */
  onBeforeSend?: () => void
  /** Opens what a chip-only handoff's context points at, before the composer inserts its chip. */
  onHandoffContext?: (context: ChatContext) => void
}

/**
 * What every chat surface does around its chat, workspace Home and organization chat alike: marks
 * the chat read whenever it is on screen and not streaming (on opening, and as each reply ends),
 * toasts its errors, and takes the sends other surfaces hand it. A handoff or live send with a
 * message or attachments goes out as the send it recorded; a chip-only handoff seeds the composer
 * with its contexts and sends nothing.
 */
export function useChatSurfaceLifecycle({
  chat: { resolvedChatId, isSending, error, sendMessage },
  owner,
  active = true,
  receivesHandoff,
  handoffMode,
  sendDefaults,
  receivesSendEvents = false,
  onBeforeSend,
  onHandoffContext,
}: ChatSurfaceLifecycleOptions) {
  useChatErrorToast({ error })

  const { mutate: markRead } = useMarkMothershipChatRead(owner)
  useEffect(() => {
    if (active && resolvedChatId && !isSending) markRead(resolvedChatId)
  }, [active, resolvedChatId, isSending, markRead])

  const sendHandedOff = useEffectEvent(
    (payload: SendPayload, resumeUserMessageId: string | undefined) => {
      onBeforeSend?.()
      const { content, fileAttachments, contexts, ...options } = {
        ...sendPayload(payload),
        ...sendDefaults,
      }
      void sendMessage(content, fileAttachments, contexts, {
        ...options,
        ...(resumeUserMessageId ? { resumeUserMessageId } : {}),
      })
    }
  )

  const consumeHandoff = useEffectEvent(() => {
    const handoff = MothershipHandoffStorage.consume(owner, undefined, handoffMode)
    if (!handoff) return
    if (handoff.message || handoff.fileAttachments?.length) {
      sendHandedOff({ ...handoff, content: handoff.message ?? '' }, handoff.resumeUserMessageId)
      return
    }
    const contexts = handoff.contexts ?? []
    if (onHandoffContext) for (const context of contexts) onHandoffContext(context)
    addMothershipContexts(contexts)
  })
  const ownerKey = typeof owner === 'string' ? owner : owner.organizationId
  /** `consume` clears the entry, so a handoff fires at most once, even across a StrictMode remount. */
  useEffect(() => {
    if (receivesHandoff) consumeHandoff()
  }, [receivesHandoff, ownerKey, handoffMode])

  useEffect(() => {
    if (!receivesSendEvents) return
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<MothershipSendMessageDetail>).detail
      if (!detail?.message) return
      event.preventDefault()
      sendHandedOff({ ...detail, content: detail.message }, detail.resumeUserMessageId)
    }
    window.addEventListener(MOTHERSHIP_SEND_MESSAGE_EVENT, handler)
    return () => window.removeEventListener(MOTHERSHIP_SEND_MESSAGE_EVENT, handler)
  }, [receivesSendEvents])
}
