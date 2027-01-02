'use client'

import { type RefObject, useEffect, useRef, useState } from 'react'
import { useResourceRouter } from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'

/** How long browsers treat a click as recent (HTML's transient activation). */
const CLICK_LIFETIME_MS = 5_000

/** Matches the longest `mailto:` the desktop app hands to a mail client. */
const MAX_APP_LINK_LENGTH = 4_096

/**
 * Where the reader just clicked, or `null` when they did not. Chromium attaches the sending frame's
 * activation to the message, which the page cannot forge. Other browsers only report the host's,
 * which a click in either one sets.
 */
function recentClick(event: MessageEvent): 'frame' | 'frame-or-host' | null {
  if ('userActivation' in event) {
    return (event.userActivation as UserActivation | null)?.isActive ? 'frame' : null
  }
  return navigator.userActivation?.isActive ? 'frame-or-host' : null
}

/** The in-app path `href` resolves to, or `null` when it leads anywhere but a workspace page. */
function workspacePath(href: string): string | null {
  try {
    const url = new URL(href, window.location.origin)
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/workspace/'))
      return null
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return null
  }
}

interface UseHtmlFrameMessagesProps {
  iframeRef: RefObject<HTMLIFrameElement | null>
  /** The document the frame is showing. */
  documentHtml: string
}

/**
 * Acts on what the sandboxed HTML preview reports: links the reader clicked, and content from other
 * sites that the preview's CSP blocked. The page inside is untrusted and can post anything, so a
 * message only ever picks between fixed outcomes and none of its text is shown.
 *
 * @returns Whether `documentHtml` had content blocked.
 */
export function useHtmlFrameMessages({
  iframeRef,
  documentHtml,
}: UseHtmlFrameMessagesProps): boolean {
  const router = useResourceRouter()
  const [blockedDocument, setBlockedDocument] = useState<string | null>(null)
  const lastHostInputAtRef = useRef(0)
  const lastAppLinkAtRef = useRef(0)

  useEffect(() => {
    /** The click that opened this preview came before the listeners below. */
    lastHostInputAtRef.current = Date.now()
    const noteHostInput = () => {
      lastHostInputAtRef.current = Date.now()
    }
    const listeners = new AbortController()
    for (const type of ['pointerdown', 'pointerup', 'keydown']) {
      window.addEventListener(type, noteHostInput, { capture: true, signal: listeners.signal })
    }
    return () => listeners.abort()
  }, [])

  useEffect(() => {
    const openLink = (event: MessageEvent, href: string) => {
      const click = recentClick(event)
      if (!click) return
      /** Covers absolute links too: the server-compiled document makes workspace links absolute. */
      const path = workspacePath(href)
      if (path) {
        router.push(path)
      } else if (/^https?:\/\//i.test(href)) {
        window.open(href, '_blank', 'noopener,noreferrer')
      } else if (/^(?:mailto|tel):/i.test(href) && href.length <= MAX_APP_LINK_LENGTH) {
        const sinceHostInput = Date.now() - lastHostInputAtRef.current
        if (click === 'frame-or-host' && sinceHostInput <= CLICK_LIFETIME_MS) return
        /** Activation outlives one message, so a click opens one app however many are posted. */
        if (Date.now() - lastAppLinkAtRef.current < CLICK_LIFETIME_MS) return
        lastAppLinkAtRef.current = Date.now()
        window.open(href, '_self')
      }
    }

    const onMessage = (event: MessageEvent) => {
      // The sandboxed frame's origin is opaque ('null'), so bind to its window:
      // any other window holding a handle to this tab could post the same shape.
      if (event.source !== iframeRef.current?.contentWindow) return
      const data = event.data as { __simPageNav?: unknown; __simPageBlocked?: unknown } | null
      if (typeof data?.__simPageNav === 'string') openLink(event, data.__simPageNav)
      /** Sim's own images are blocked only until the host inlines them. */
      if (
        typeof data?.__simPageBlocked === 'string' &&
        data.__simPageBlocked !== window.location.origin
      ) {
        setBlockedDocument(documentHtml)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [iframeRef, router, documentHtml])

  return blockedDocument === documentHtml
}
