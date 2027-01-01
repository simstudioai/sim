import { createContext, type RefObject, useContext, useEffect, useImperativeHandle } from 'react'
import { isOverlayOpen } from '@sim/emcn'
import { usePathname } from 'next/navigation'
import { SIM_NEW_TAB_PATH } from '@/lib/navigation/browser-extension'
import { isMobileViewport } from '@/hooks/use-is-mobile'

/** Requests textarea focus without interrupting dialogs and reports whether that textarea is active. */
export interface ChatInputFocusHandle {
  focus: () => void
  isFocused: () => boolean
}

export const ChatInputFocusContext = createContext<RefObject<ChatInputFocusHandle | null> | null>(
  null
)

interface UseChatInputFocusProps {
  textareaRef: RefObject<HTMLTextAreaElement | null>
}

/**
 * Focuses a newly opened chat, unless typing is elsewhere, an overlay is open, or the window is
 * inactive. The Chrome new tab opens with the address bar focused, so there the composer instead
 * takes the page's first focus, unless that focus lands on a control.
 */
export function useChatInputFocus({ textareaRef }: UseChatInputFocusProps) {
  const requestedFocus = useContext(ChatInputFocusContext)
  const newTab = usePathname() === SIM_NEW_TAB_PATH
  useImperativeHandle(
    requestedFocus,
    () => ({
      focus: () => {
        if (!isOverlayOpen()) textareaRef.current?.focus()
      },
      isFocused: () =>
        textareaRef.current !== null && document.activeElement === textareaRef.current,
    }),
    [textareaRef]
  )
  useEffect(() => {
    const focusUnlessBusy = () => {
      if (isMobileViewport() || !document.hasFocus() || isOverlayOpen()) return
      const active = document.activeElement
      if (
        active instanceof HTMLElement &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) || active.isContentEditable)
      ) {
        return
      }
      textareaRef.current?.focus()
    }
    let frame = window.requestAnimationFrame(focusUnlessBusy)
    // The focused element settles after the window's focus event, so it is read a frame later.
    const onFirstFocus = () => {
      frame = window.requestAnimationFrame(() => {
        if (document.activeElement === document.body) focusUnlessBusy()
      })
    }
    const waitForFocus = newTab && !document.hasFocus()
    if (waitForFocus) window.addEventListener('focus', onFirstFocus, { once: true })
    return () => {
      window.cancelAnimationFrame(frame)
      if (waitForFocus) window.removeEventListener('focus', onFirstFocus)
    }
  }, [textareaRef, newTab])
}
