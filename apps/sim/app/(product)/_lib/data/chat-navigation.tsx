'use client'

import { createContext, type ReactNode, useContext } from 'react'
import { useRouter } from 'next/navigation'

const OpensOutsideContext = createContext(false)

interface ChatNavigationProviderProps {
  /** Sim's pages open in a window of their own, for a frame too small to leave. */
  opensOutside: boolean
  children: ReactNode
}

/** Sets where the chat below it opens Sim's pages: in place, or outside its frame. */
export function ChatNavigationProvider({ opensOutside, children }: ChatNavigationProviderProps) {
  return (
    <OpensOutsideContext.Provider value={opensOutside}>{children}</OpensOutsideContext.Provider>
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
    if (opensOutside) window.open(href, '_blank')
    else router.push(href)
  }
}
