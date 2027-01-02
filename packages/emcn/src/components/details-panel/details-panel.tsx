'use client'

import {
  type CSSProperties,
  forwardRef,
  type HTMLAttributes,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
} from 'react'
import { ArrowLeft, X } from '../../icons'
import { cn } from '../../lib/cn'
import { assignRef } from '../../lib/ref'
import { Button } from '../button/button'
import { OverflowText } from '../overflow-text/overflow-text'
import { PanelResizer, type PanelResizerProps } from '../panel-resizer/panel-resizer'
import { Tooltip } from '../tooltip/tooltip'

/** The panel's resize handle: its name, width and bounds, keyboard steps and drag start. */
export interface DetailsPanelResize extends Pick<
  PanelResizerProps,
  'value' | 'onStep' | 'onPointerDown'
> {
  /** Accessible name, e.g. `Resize log details panel`. */
  label: string
  value: number
  min: number
  max: number
}

interface DetailsPanelProps extends HTMLAttributes<HTMLDivElement> {
  /**
   * Slide the panel into view. Closed content stays mounted but inert and unnamed, so a closed
   * panel never competes with an open one for its landmark name.
   */
  open: boolean
  /** Controlled width, including responsive CSS expressions such as clamp(). */
  width: NonNullable<CSSProperties['width']>
  /** The left-edge {@link PanelResizer}; width state stays with the caller. */
  resize: DetailsPanelResize
  /**
   * Where focus goes when the panel closes with focus inside it, such as the row it showed.
   * Without it, focus goes back to what had it when the panel opened.
   */
  returnFocus?: () => void
}

/**
 * Non-modal details sidebar with a right-edge slide and a {@link PanelResizer} on its left edge.
 * Its parent supplies the positioned containing block. Content, keyboard commands,
 * and persisted width remain owned by the caller. A closed panel goes inert, so when it closes
 * with focus inside, focus moves out to `returnFocus` or back to what had it before it opened.
 *
 * @example
 * <DetailsPanel open={open} width={width} resize={{ ...resize, label: 'Resize log details panel' }}
 *   aria-label='Log details sidebar'>
 *   {content}
 * </DetailsPanel>
 */
export const DetailsPanel = forwardRef<HTMLDivElement, DetailsPanelProps>(
  (
    {
      open,
      width,
      resize,
      className,
      style,
      children,
      returnFocus,
      'aria-label': ariaLabel,
      'aria-labelledby': ariaLabelledBy,
      ...props
    },
    ref
  ) => {
    const panelRef = useRef<HTMLDivElement | null>(null)
    const setPanelRef = useCallback(
      (node: HTMLDivElement | null) => {
        panelRef.current = node
        assignRef(ref, node)
      },
      [ref]
    )
    const openerRef = useRef<HTMLElement | null>(null)
    const returnFocusRef = useRef(returnFocus)
    useLayoutEffect(() => {
      returnFocusRef.current = returnFocus
    })
    const wasOpenRef = useRef(open)
    useLayoutEffect(() => {
      const wasOpen = wasOpenRef.current
      wasOpenRef.current = open
      const active = document.activeElement
      if (open) {
        if (active instanceof HTMLElement && !panelRef.current?.contains(active))
          openerRef.current = active
        return
      }
      if (!wasOpen) return
      const opener = openerRef.current
      openerRef.current = null
      const focusInPanel =
        !active || active === document.body || panelRef.current?.contains(active)
      if (!focusInPanel) return
      if (returnFocusRef.current) returnFocusRef.current()
      else if (opener?.isConnected) opener.focus()
    }, [open])

    const cssWidth = typeof width === 'number' ? `${width}px` : width
    const widthStyle = { '--details-panel-width': cssWidth } as CSSProperties
    const { width: _styleWidth, ...panelStyle } = style ?? {}

    return (
      <>
        {open && (
          <PanelResizer
            className='absolute top-0 right-[calc(var(--details-panel-width)_-_4px)] bottom-0 z-[var(--z-dropdown)] hidden w-2 md:block'
            style={widthStyle}
            aria-label={resize.label}
            value={resize.value}
            aria-valuemin={Math.round(resize.min)}
            aria-valuemax={Math.round(resize.max)}
            onStep={resize.onStep}
            onPointerDown={resize.onPointerDown}
          />
        )}
        <div
          {...props}
          ref={setPanelRef}
          aria-label={open ? ariaLabel : undefined}
          aria-labelledby={open ? ariaLabelledBy : undefined}
          inert={!open || props.inert}
          className={cn(
            'absolute top-0 right-0 bottom-0 z-[var(--z-dropdown)] w-full overflow-hidden border-l bg-[var(--bg)] transition-transform duration-200 ease-out motion-reduce:transition-none md:w-[var(--details-panel-width)]',
            open ? 'translate-x-0' : 'translate-x-full',
            className
          )}
          style={{ ...panelStyle, ...widthStyle }}
        >
          {children}
        </div>
      </>
    )
  }
)

DetailsPanel.displayName = 'DetailsPanel'

/**
 * The header buttons' touch floor on a phone. A 44px button draws its 16px glyph 14px in, not the
 * 28px button's 6px, so `edge` alone would leave the glyph 8px inside the title's line. On touch the
 * header pads 14px and Back and Close pull out by that 14px instead: each glyph sits on the title's
 * line and each box ends flush with the panel, whose `overflow-hidden` would clip a deeper pull.
 */
const HEADER_BUTTON_TOUCH = 'flex-none max-md:pointer-coarse:size-11'

interface DetailsPanelHeaderProps {
  title: string
  onClose: () => void
  /** Close's accessible name and tooltip; name the panel when a page shows more than one. */
  closeLabel?: string
  /** The panel also closes on Escape, so Close's tooltip shows the key. */
  escapeCloses?: boolean
  /** Shows a back button before the title. */
  onBack?: () => void
  /** Icon buttons before Close (`size='icon'`), such as previous and next. */
  actions?: ReactNode
}

/**
 * The one header of a side panel (a {@link DetailsPanel}, a table's sidebar, a meeting's
 * transcript): a 48px bar over a rule with an optional back button, the title, any `actions`, and
 * the 28px Close.
 *
 * @example
 * <DetailsPanelHeader title='Log details' onClose={onClose} escapeCloses actions={navigation} />
 */
export function DetailsPanelHeader({
  title,
  onClose,
  closeLabel = 'Close',
  escapeCloses = false,
  onBack,
  actions,
}: DetailsPanelHeaderProps) {
  const close = (
    <Button
      variant='ghost'
      size='icon'
      edge='end'
      onClick={onClose}
      className={cn(HEADER_BUTTON_TOUCH, 'max-md:pointer-coarse:-mr-3.5')}
      aria-label={closeLabel}
    >
      <X className='size-4' />
    </Button>
  )
  return (
    <div className='flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2 max-md:pointer-coarse:px-3.5 max-md:pointer-coarse:py-0.5'>
      <div className='flex min-w-0 items-center gap-0.5'>
        {onBack && (
          <Button
            variant='ghost'
            size='icon'
            edge='start'
            onClick={onBack}
            className={cn(HEADER_BUTTON_TOUCH, 'max-md:pointer-coarse:-ml-3.5')}
            aria-label='Back'
          >
            <ArrowLeft className='size-4' />
          </Button>
        )}
        <h2 className='flex min-w-0'>
          <OverflowText label={title} className='text-sm text-[var(--text-primary)]' />
        </h2>
      </div>
      <div className='flex flex-none items-center gap-0.5'>
        {actions}
        {escapeCloses ? (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>{close}</Tooltip.Trigger>
            <Tooltip.Content>
              <Tooltip.Shortcut keys='Esc'>{closeLabel}</Tooltip.Shortcut>
            </Tooltip.Content>
          </Tooltip.Root>
        ) : (
          close
        )}
      </div>
    </div>
  )
}

const DETAILS_CARD_CLASS =
  'rounded-md border border-[var(--border)] bg-[var(--surface-detail-card)]'

type DetailsCardProps = {
  children: ReactNode
  /** Layout only. */
  className?: string
} & (
  | { layout?: 'rows'; label?: never; error?: never }
  | {
      layout: 'block'
      /** The caption over the block's content. */
      label?: string
      /** The caption in the error ink, for a failure. */
      error?: boolean
    }
)

/**
 * The one bordered card on a details panel. `rows` (the default) stacks {@link DetailsCardRow}s
 * between rules; `block` holds free content (code, files, a message) under an optional caption.
 * Both put their text 12px in, so a block card's caption lines up with a rows card's labels.
 *
 * @example
 * <DetailsCard>
 *   <DetailsCardRow label='Status'>{status}</DetailsCardRow>
 *   <DetailsCardRow label='Duration'>{duration}</DetailsCardRow>
 * </DetailsCard>
 * <DetailsCard layout='block' label='Workflow input'>{code}</DetailsCard>
 */
export function DetailsCard({ children, className, layout, label, error }: DetailsCardProps) {
  if (layout !== 'block') {
    return (
      <div
        className={cn(
          'divide-y divide-[var(--border)] overflow-hidden',
          DETAILS_CARD_CLASS,
          className
        )}
      >
        {children}
      </div>
    )
  }
  return (
    <div className={cn('flex flex-col gap-1.5 px-3 py-2', DETAILS_CARD_CLASS, className)}>
      {label !== undefined && (
        <span
          className={cn(
            'text-caption',
            error ? 'text-[var(--text-error)]' : 'text-[var(--text-muted)]'
          )}
        >
          {label}
        </span>
      )}
      {children}
    </div>
  )
}

interface DetailsCardRowProps {
  label: string
  /** The value; nothing (`null`, `undefined`, `''`, `false`) shows the one missing-value mark, `—`. */
  children?: ReactNode
}

const DETAILS_CARD_ROW_TEXT_CLASS = 'text-caption text-[var(--text-muted)] tabular-nums'

/**
 * A read-only label and value on one 40px line of a {@link DetailsCard}: caption text in the muted
 * ink, the label capped at half the row. A clipped label or text value fades and shows its full
 * text in a tooltip ({@link OverflowText}); a number never shrinks, and rich content truncates at
 * the end. It takes no hover, because it does nothing when pressed.
 */
export function DetailsCardRow({ label, children }: DetailsCardRowProps) {
  const missing =
    children === null || children === undefined || children === '' || children === false
  const value = missing ? '—' : children
  return (
    <div className='flex h-10 min-w-0 items-center justify-between gap-4 px-3'>
      <OverflowText
        label={label}
        className='max-w-1/2 shrink-0 text-caption text-[var(--text-muted)]'
      />
      {typeof value === 'string' ? (
        <OverflowText label={value} className={cn('text-right', DETAILS_CARD_ROW_TEXT_CLASS)} />
      ) : (
        <span
          className={cn(
            'text-right',
            typeof value === 'number' ? 'shrink-0' : 'min-w-0 truncate',
            DETAILS_CARD_ROW_TEXT_CLASS
          )}
        >
          {value}
        </span>
      )}
    </div>
  )
}
