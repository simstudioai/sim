import {
  type ReactNode,
  type RefObject,
  useEffectEvent,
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
  placeholder?: string
  'aria-label'?: string
  /** Defaults to the Search mark; `null` leaves the field with no leading control. */
  leadingControls?: ReactNode
  voiceControl?: ReactNode
  submitControl: ReactNode
}

/** The Search field: one line that grows into a box when the text needs room. */
export function SearchInputBar({
  leadingControls,
  inputRef,
  value,
  disabled = false,
  onChange,
  onSubmit,
  placeholder = 'Search your sources…',
  'aria-label': ariaLabel = 'Search your sources',
  voiceControl,
  submitControl,
}: SearchInputBarProps) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const leadingRef = useRef<HTMLDivElement>(null)
  const trailingRef = useRef<HTMLDivElement>(null)
  const textMeasureRef = useRef<HTMLSpanElement>(null)
  const [expanded, setExpanded] = useState(value.includes('\n'))

  /**
   * Measure against the compact width so expanding the field cannot cause a wrap/collapse loop.
   * One observer per mount re-measures on resize; typing re-measures only the text.
   */
  const measure = useEffectEvent(() => {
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
  })

  useLayoutEffect(() => {
    measure()
  }, [value])

  useLayoutEffect(() => {
    const elements = [scrollerRef.current, leadingRef.current, trailingRef.current]
    measure()
    const observer = new ResizeObserver(() => measure())
    for (const element of elements) if (element) observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={scrollerRef}
      className='relative min-h-[46px] w-full rounded-composer border border-[var(--border)] bg-[var(--surface-popup)] px-3 py-2 shadow-ambient'
    >
      <InputToolbar
        leadingRef={leadingRef}
        trailingRef={trailingRef}
        leadingControls={
          leadingControls === undefined ? (
            <Search className='size-4 shrink-0 text-[var(--text-icon)]' />
          ) : (
            leadingControls
          )
        }
        showEffortSelector={false}
        voiceControl={voiceControl}
        submitControl={submitControl}
        expanded={expanded}
        editor={
          <GrowingTextarea
            inputRef={inputRef}
            scrollerRef={scrollerRef}
            value={value}
            disabled={disabled}
            compact={!expanded}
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
      <div aria-hidden className='pointer-events-none absolute size-0 overflow-hidden'>
        <span ref={textMeasureRef} className={cn(PROMPT_TEXT_CLASSES, 'whitespace-pre')}>
          {value}
        </span>
      </div>
    </div>
  )
}
