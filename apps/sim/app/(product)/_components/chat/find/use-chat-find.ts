'use client'

import { type RefObject, useRef } from 'react'
import { type FindText, useTextFind } from '@/app/(product)/_lib/data/find-shortcut'

/**
 * The thread's searchable text: a person's message and an assistant's prose. Activity, cards and
 * automated notices are not marked, so find never reaches into them. Past the limit the newest
 * messages keep their matches, which are the ones nearest the conversation's end.
 */
const CHAT_TEXT: FindText = {
  root: '[data-chat-find]',
  excluded:
    'button, section, [aria-hidden="true"], [role="status"], [role="alert"], [data-footnotes], [data-footnote-ref]',
  block: 'p, h1, h2, h3, h4, h5, h6, pre, li, td, th',
  keep: 'last',
  highlight: 'chat-find',
}

interface UseChatFindProps {
  chatId?: string
  /** The rendered thread find reads. */
  threadRef: RefObject<HTMLElement | null>
  /** The thread's scroll viewport. */
  viewportRef: RefObject<HTMLElement | null>
}

/**
 * Find in chat, opened by Cmd/Ctrl+F inside the conversation. It reads the rendered thread, so
 * fixture and live transcripts behave alike and a streaming reply joins the results.
 */
export function useChatFind({ chatId, threadRef, viewportRef }: UseChatFindProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const find = useTextFind({
    find: CHAT_TEXT,
    scope: chatId,
    enabled: true,
    contentRef: threadRef,
    viewportRef,
    containerRef,
  })
  return { containerRef, ...find }
}
