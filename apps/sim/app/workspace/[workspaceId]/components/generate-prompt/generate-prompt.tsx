'use client'

import { useRef, useState } from 'react'
import { Button, ChipInput, cn } from '@sim/emcn'
import { ArrowUp, Wand } from '@sim/emcn/icons'

interface GeneratePromptProps {
  isLoading: boolean
  isStreaming: boolean
  onSubmit: (prompt: string) => void
  /** Layout only. */
  className?: string
}

/**
 * The one "Generate" control: a quiet small button that swaps into an inline
 * prompt and hands the trimmed prompt to the caller's AI stream. A field's label
 * row and the custom tool editor both offer it. Owns only its transient input.
 */
export function GeneratePrompt({
  isLoading,
  isStreaming,
  onSubmit,
  className,
}: GeneratePromptProps) {
  const [isActive, setIsActive] = useState(false)
  const [prompt, setPrompt] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const busy = isLoading || isStreaming

  const submit = () => {
    const trimmed = prompt.trim()
    if (!trimmed || busy) return
    onSubmit(trimmed)
    setPrompt('')
    setIsActive(false)
  }

  if (!isActive) {
    return (
      <Button
        variant='quiet'
        size='sm'
        disabled={busy}
        className={className}
        onClick={() => {
          setIsActive(true)
          setPrompt('')
          requestAnimationFrame(() => inputRef.current?.focus())
        }}
      >
        <Wand className='size-3.5' />
        Generate
      </Button>
    )
  }

  return (
    <div className={cn('flex min-w-0 items-center gap-1', className)}>
      <ChipInput
        ref={inputRef}
        value={isStreaming ? 'Generating…' : prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onBlur={(e) => {
          if (e.relatedTarget instanceof HTMLElement && e.relatedTarget.closest('button')) return
          if (!prompt.trim() && !isStreaming) setIsActive(false)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            submit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            setPrompt('')
            setIsActive(false)
          }
        }}
        disabled={isStreaming}
        autoComplete='off'
        aria-label='Describe what to generate'
        placeholder='Describe what to generate…'
        className='h-6 w-[220px] min-w-0 shrink'
        inputClassName='text-caption'
      />
      <Button
        variant='primary'
        size='icon-sm'
        aria-label='Generate'
        disabled={!prompt.trim() || isStreaming}
        onClick={submit}
      >
        <ArrowUp className='size-3.5' />
      </Button>
    </div>
  )
}
