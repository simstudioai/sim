import { type KeyboardEvent, useLayoutEffect, useRef } from 'react'
import { isImeKeyEvent } from '@sim/emcn'

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), [tabindex]'

/**
 * Enter and Escape end a rename from the keyboard and take the field out of the DOM. Call the
 * returned handler from the field's `onKeyDown`: it notes the row the field sits in, found by
 * `idAttribute`, and once the field is gone focus goes back to that row (or the row rendered in
 * its place) inside the same list, or to the row's first focusable control, instead of dropping to
 * the page. Focus the person moved elsewhere is left alone.
 */
export function useRenameFocusReturn(idAttribute: string) {
  const returnToRef = useRef<{ id: string; scope: ParentNode & Node } | null>(null)

  useLayoutEffect(
    () => () => {
      const returnTo = returnToRef.current
      if (!returnTo) return
      requestAnimationFrame(() => {
        const active = document.activeElement
        if (active && active !== document.body) return
        const scope = returnTo.scope.isConnected ? returnTo.scope : document
        const row = scope.querySelector<HTMLElement>(
          `[${idAttribute}="${CSS.escape(returnTo.id)}"]`
        )
        const target = row?.matches(FOCUSABLE) ? row : row?.querySelector<HTMLElement>(FOCUSABLE)
        target?.focus()
      })
    },
    [idAttribute]
  )

  return (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeKeyEvent(event) || (event.key !== 'Enter' && event.key !== 'Escape')) return
    const row = event.currentTarget.closest(`[${idAttribute}]`)
    const id = row?.getAttribute(idAttribute)
    returnToRef.current = row && id ? { id, scope: row.parentElement ?? document } : null
  }
}
