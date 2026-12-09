/**
 * Restores the cursor position in a textarea after a dropdown insertion.
 * Schedules a macrotask (via setTimeout) that runs after React's controlled-component commit
 * so that the cursor position sticks.
 *
 * @param textarea - The textarea element to restore cursor in (may be null)
 * @param newCursorPosition - The exact position to place the cursor at
 */
export function restoreCursorAfterInsertion(
  textarea: HTMLTextAreaElement | null,
  newCursorPosition: number
): void {
  setTimeout(() => {
    if (textarea) {
      textarea.focus()
      textarea.selectionStart = newCursorPosition
      textarea.selectionEnd = newCursorPosition
    }
  }, 0)
}

/** Escapes text for insertion into the markup a code editor's `highlight` prop returns. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** A reference masked out of the source while Prism tokenizes the rest. */
export interface HighlightPlaceholder {
  placeholder: string
  original: string
  emphasized?: boolean
}

/**
 * Swaps each placeholder in Prism's output back for its colored reference. The result is injected
 * as HTML and a reference can hold any stored text, so every original is escaped.
 */
export function restoreHighlightPlaceholders(
  highlightedCode: string,
  placeholders: HighlightPlaceholder[]
): string {
  return placeholders.reduce(
    (html, { placeholder, original, emphasized }) =>
      html.replace(
        placeholder,
        () =>
          `<span style="color: var(--brand-secondary);${emphasized ? ' font-weight: 500;' : ''}">${escapeHtml(original)}</span>`
      ),
    highlightedCode
  )
}
