/** Puts the caret back after React commits an insertion, so it lands after the inserted text. */
export function placeCaret(field: HTMLTextAreaElement | HTMLInputElement | null, position: number) {
  setTimeout(() => {
    if (!field) return
    field.focus()
    field.selectionStart = position
    field.selectionEnd = position
  })
}
