'use client'

import { type RefObject, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

/** How long browsers treat a click as recent (HTML's transient activation). */
const CLICK_LIFETIME_MS = 5_000

/** Matches the longest `mailto:` the desktop app hands to a mail client. */
const MAX_APP_LINK_LENGTH = 4_096

/**
 * Whether the reader just clicked inside the frame that sent `event`. Chromium attaches the sender's
 * activation to the message, which the page cannot forge; undefined where the browser does not say.
 */
function wasFrameClicked(event: MessageEvent): boolean | undefined {
  if (!('userActivation' in event)) return undefined
  return (event.userActivation as UserActivation | null)?.isActive === true
}

/**
 * Whether a recent click can only have been in the frame. The host's activation covers clicks in
 * both, so it counts once the host's own last input is too old to explain it.
 */
function wasOnlyFrameClicked(lastHostInputAt: number): boolean {
  return (
    navigator.userActivation?.isActive === true && Date.now() - lastHostInputAt > CLICK_LIFETIME_MS
  )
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
  const router = useRouter()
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
      const clicked = wasFrameClicked(event)
      if (clicked === false) return
      if (href.startsWith('/workspace/')) {
        router.push(href)
      } else if (/^https?:\/\//i.test(href)) {
        // The server-compiled document absolutizes workspace links (so a
        // DOWNLOADED copy reaches Sim) — recognize our own origin and route
        // in-app rather than spawning a new tab of the whole app.
        try {
          const url = new URL(href)
          if (url.origin === window.location.origin && url.pathname.startsWith('/workspace/')) {
            router.push(`${url.pathname}${url.search}${url.hash}`)
            return
          }
        } catch {}
        window.open(href, '_blank', 'noopener,noreferrer')
      } else if (/^(?:mailto|tel):/i.test(href) && href.length <= MAX_APP_LINK_LENGTH) {
        if (!clicked && !wasOnlyFrameClicked(lastHostInputAtRef.current)) return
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
