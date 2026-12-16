'use client'

import { createContext, type MouseEvent, type ReactNode, useContext } from 'react'
import { useRouter } from 'next/navigation'
import styles from '@/app/(product)/_components/chat/navigation/navigation.module.css'
import { openLinkInNewTab } from '@/app/(product)/_lib/shared/row-links'

const OpensOutsideContext = createContext(false)

/**
 * A click on a plain link to another of Sim's pages, sent to a window of its own. A new-tab or
 * download link keeps its own behavior.
 */
function openSimLinkOutside(event: MouseEvent) {
  const link = event.target instanceof Element ? event.target.closest('a') : null
  if (
    !link?.href ||
    link.target === '_blank' ||
    link.hasAttribute('download') ||
    link.origin !== window.location.origin
  )
    return
  event.preventDefault()
  event.stopPropagation()
  openLinkInNewTab(link.href)
}

interface ChatNavigationProviderProps {
  /** Sim's pages open in a window of their own, for a frame too small to leave. */
  opensOutside: boolean
  children: ReactNode
}

/**
 * Sets where the chat below it opens Sim's pages: in place, or outside its frame. Outside, it owns
 * both ways a page opens: a card's navigation through {@link useChatNavigate}, and a click on a
 * link in a message.
 */
export function ChatNavigationProvider({ opensOutside, children }: ChatNavigationProviderProps) {
  return (
    <OpensOutsideContext.Provider value={opensOutside}>
      {opensOutside ? (
        <div className={styles.outside} onClickCapture={openSimLinkOutside}>
          {children}
        </div>
      ) : (
        children
      )}
    </OpensOutsideContext.Provider>
  )
}

/**
 * Opens one of Sim's pages from a chat card: in place, or in a window of its own when the chat sits
 * in a frame that must keep its view, as the floating meeting window keeps its recording controls.
 */
export function useChatNavigate(): (href: string) => void {
  const router = useRouter()
  const opensOutside = useContext(OpensOutsideContext)
  return (href) => {
    if (opensOutside) openLinkInNewTab(href)
    else router.push(href)
  }
}
