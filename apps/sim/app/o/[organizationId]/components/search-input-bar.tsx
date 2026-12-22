import {
  type ClipboardEventHandler,
  type KeyboardEventHandler,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { cn } from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import { PROMPT_TEXT_CLASSES } from '@/app/workspace/[workspaceId]/home/components/user-input/components/constants'
import { GrowingTextarea } from '@/app/workspace/[workspaceId]/home/components/user-input/components/growing-textarea'
import { InputToolbar } from '@/app/workspace/[workspaceId]/home/components/user-input/components/input-toolbar'

interface SearchInputBarProps {
  inputRef: RefObject<HTMLTextAreaElement | null>
  value: string
  disabled?: boolean
  onChange: (value: string) => void
  onSubmit: () => void
  onPaste?: ClipboardEventHandler<HTMLTextAreaElement>
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>
  placeholder?: string
  'aria-label'?: string
  leadingControls?: ReactNode
  attachments?: ReactNode
  selectionControl?: ReactNode
  voiceControl?: ReactNode
  submitControl: ReactNode
  floating?: boolean
}

/** Canonical Search bar shared by raw search and conversational Search. */
export function SearchInputBar({
  leadingControls,
  attachments,
  inputRef,
  value,
  disabled = false,
  onChange,
  onSubmit,
  onPaste,
  onKeyDown,
  placeholder = 'Search your sources',
  'aria-label': ariaLabel = 'Search your sources',
  selectionControl,
  voiceControl,
  submitControl,
  floating = false,
}: SearchInputBarProps) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const leadingRef = useRef<HTMLDivElement>(null)
  const trailingRef = useRef<HTMLDivElement>(null)
  const textMeasureRef = useRef<HTMLSpanElement>(null)
  const [expanded, setExpanded] = useState(value.includes('\n'))
  const hasAttachments = Boolean(attachments)

  /**
   * Measure against the compact width so expanding the field cannot cause a wrap/collapse loop.
   * One observer per mount re-measures on resize; typing re-measures only the text.
   */
  const measureRef = useRef<() => void>(() => {})
  measureRef.current = () => {
    const bar = scrollerRef.current
    const leading = leadingRef.current
    const trailing = trailingRef.current
    const text = textMeasureRef.current
    const toolbar = leading?.parentElement
    if (!bar || !leading || !trailing || !text || !toolbar) return
    if (value.includes('\n')) {
      setExpanded(true)
      return
    }
    const style = getComputedStyle(bar)
    const compactWidth =
      bar.clientWidth -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight) -
      leading.offsetWidth -
      trailing.offsetWidth -
      Number.parseFloat(getComputedStyle(toolbar).columnGap) * 2
    setExpanded(text.getBoundingClientRect().width > Math.max(0, compactWidth))
  }

  useLayoutEffect(() => {
    measureRef.current()
  }, [value])

  useLayoutEffect(() => {
    const elements = [scrollerRef.current, leadingRef.current, trailingRef.current]
    measureRef.current()
    const observer = new ResizeObserver(() => measureRef.current())
    for (const element of elements) if (element) observer.observe(element)
    return () => observer.disconnect()
  }, [hasAttachments])

  return (
    <div
      ref={scrollerRef}
      className={cn(
        'relative min-h-[46px] w-full rounded-[20px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2',
        floating && 'shadow-ambient'
      )}
    >
      {attachments}
      <InputToolbar
        leadingRef={leadingRef}
        trailingRef={trailingRef}
        leadingControls={
          leadingControls ?? <Search className='size-4 shrink-0 text-[var(--text-icon)]' />
        }
        showModelSelector={false}
        selectionControl={selectionControl}
        voiceControl={voiceControl}
        submitControl={submitControl}
        expanded={hasAttachments || expanded}
        editor={
          <GrowingTextarea
            inputRef={inputRef}
            scrollerRef={scrollerRef}
            value={value}
            disabled={disabled}
            compact={!hasAttachments && !expanded}
            className={hasAttachments ? 'min-h-[56px]' : undefined}
            maxHeight={200}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              onKeyDown?.(event)
              if (event.defaultPrevented) return
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                onSubmit()
              }
            }}
            onPaste={onPaste}
            placeholder={placeholder}
            aria-label={ariaLabel}
            autoComplete='off'
            spellCheck={false}
          />
        }
      />
      <div aria-hidden className='pointer-events-none absolute size-0 overflow-hidden'>
        <span ref={textMeasureRef} className={cn(PROMPT_TEXT_CLASSES, 'whitespace-pre')}>
          {value}
        </span>
      </div>
    </div>
  )
}
