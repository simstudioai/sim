'use client'

import { type ReactNode, type RefObject, useRef } from 'react'
import { cn } from '@sim/emcn-legacy'
import { GrowingTextarea } from '@/components/mothership-chat/user-input/components/growing-textarea'
import { InputToolbar } from '@/components/mothership-chat/user-input/components/input-toolbar'

interface AskInputProps {
  inputRef: RefObject<HTMLTextAreaElement | null>
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  placeholder: string
  'aria-label': string
  submitControl: ReactNode
}

/** The question field under a meeting's Ask chat: Enter asks, Shift+Enter starts a new line. */
export function AskInput({
  inputRef,
  value,
  onChange,
  onSubmit,
  placeholder,
  'aria-label': ariaLabel,
  submitControl,
}: AskInputProps) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const expanded = value.includes('\n')
  return (
    <div
      ref={scrollerRef}
      className={cn(
        'relative min-h-[46px] w-full rounded-full border border-[var(--border-1)] bg-[var(--white)] px-2.5 py-2 dark:bg-[var(--surface-4)]',
        expanded && 'rounded-2xl'
      )}
    >
      <InputToolbar
        leadingControls={null}
        showModelSelector={false}
        submitControl={submitControl}
        expanded={expanded}
        editor={
          <GrowingTextarea
            inputRef={inputRef}
            scrollerRef={scrollerRef}
            value={value}
            maxHeight={200}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                onSubmit()
              }
            }}
            placeholder={placeholder}
            aria-label={ariaLabel}
            autoComplete='off'
            spellCheck={false}
          />
        }
      />
    </div>
  )
}
