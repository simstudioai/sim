import type { Ref } from 'react'
import { isImeKeyEvent } from '@sim/emcn'

interface ToolbarInputProps {
  label: string
  placeholder: string
  inputMode?: 'text' | 'url'
  value: string
  onChange: (value: string) => void
  onCommit: () => void
  onCancel: () => void
  inputRef: Ref<HTMLInputElement>
  readOnly?: boolean
  invalid?: boolean
}

/** Flush toolbar field; ChipInput's standalone field chrome would break the shared floating bar. */
export function ToolbarInput({
  label,
  placeholder,
  inputMode = 'text',
  value,
  onChange,
  onCommit,
  onCancel,
  inputRef,
  readOnly = false,
  invalid = false,
}: ToolbarInputProps) {
  return (
    <input
      ref={inputRef}
      aria-label={label}
      aria-invalid={invalid || undefined}
      type='text'
      inputMode={inputMode}
      value={value}
      readOnly={readOnly}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (isImeKeyEvent(event)) {
          event.stopPropagation()
          return
        }
        if (event.key === 'Enter' && !readOnly) {
          event.preventDefault()
          onCommit()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          onCancel()
        }
      }}
      placeholder={placeholder}
      className='h-7.5 w-55 bg-transparent px-2 text-sm text-[var(--text-primary)] outline-hidden placeholder:text-[var(--text-muted)] max-sm:h-10'
    />
  )
}
