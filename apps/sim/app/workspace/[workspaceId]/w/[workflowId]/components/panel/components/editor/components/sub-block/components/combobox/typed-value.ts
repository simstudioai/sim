type TypedValueOption = string | { id: string; displayLabel?: string }

/**
 * The value an editable combobox stores for the text in its input. Text naming an option's id
 * stores that id. Text naming a picker-only `displayLabel`, which every host of an open model
 * shares, stores the current selection when it carries that label and otherwise the first
 * option that does, so a readable name never persists as a value. Any other text is stored as
 * typed: a reference, a custom model id, a fine-tune, an Ollama tag.
 */
export function resolveTypedOptionValue(
  text: string,
  options: readonly TypedValueOption[],
  currentValue: unknown
): string {
  const labelled: string[] = []
  for (const option of options) {
    if (typeof option === 'string') {
      if (option === text) return option
      continue
    }
    if (option.id === text) return option.id
    if (option.displayLabel === text) labelled.push(option.id)
  }
  return labelled.find((id) => id === currentValue) ?? labelled[0] ?? text
}
