import type { KeyboardEvent } from 'react'

interface KeyboardActivationOptions {
  stopPropagation?: boolean
}

function isKeyboardActivation(event: KeyboardEvent) {
  return event.key === 'Enter' || event.key === ' '
}

/**
 * Whether a key press belongs to an input method editor (Japanese, Chinese, Korean, …) composing
 * text, so Enter or Space commits the composition instead of submitting. Safari fires the
 * committing Enter after `compositionend` with `isComposing` false and `keyCode` 229, so both are
 * read. Takes a React or a native keyboard event.
 */
export function isImeKeyEvent(event: KeyboardEvent | globalThis.KeyboardEvent): boolean {
  const native = 'nativeEvent' in event ? event.nativeEvent : event
  return native.isComposing || native.keyCode === 229
}

export function handleKeyboardActivation(
  event: KeyboardEvent,
  action: () => void,
  options: KeyboardActivationOptions = {}
) {
  if (!isKeyboardActivation(event)) return

  event.preventDefault()

  if (options.stopPropagation) {
    event.stopPropagation()
  }

  action()
}

/**
 * Whether the element matches `:focus-visible`. A browser without the selector throws on it;
 * there any focus counts as visible, so a reveal meant for keyboard focus still shows.
 */
export function matchesFocusVisible(element: Element): boolean {
  try {
    return element.matches(':focus-visible')
  } catch {
    return true
  }
}
