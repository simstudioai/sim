import { type CSSProperties, forwardRef, type HTMLAttributes } from 'react'
import { cn } from '../../lib/cn'
import { PanelResizer, type PanelResizerProps } from '../panel-resizer/panel-resizer'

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

export interface DetailsPanelProps extends HTMLAttributes<HTMLDivElement> {
  /**
   * Slide the panel into view. Closed content stays mounted but inert and unnamed, so a closed
   * panel never competes with an open one for its landmark name.
   */
  open: boolean
  /** Controlled width, including responsive CSS expressions such as clamp(). */
  width: NonNullable<CSSProperties['width']>
  /** The left-edge {@link PanelResizer}; width state stays with the caller. */
  resize: DetailsPanelResize
}

/**
 * Non-modal details sidebar with a right-edge slide and a {@link PanelResizer} on its left edge.
 * Its parent supplies the positioned containing block. Content, keyboard commands,
 * and persisted width remain owned by the caller.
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
      'aria-label': ariaLabel,
      'aria-labelledby': ariaLabelledBy,
      ...props
    },
    ref
  ) => {
    const cssWidth = typeof width === 'number' ? `${width}px` : width
    const widthStyle = { '--details-panel-width': cssWidth } as CSSProperties
    const { width: _styleWidth, ...panelStyle } = style ?? {}

    return (
      <>
        {open && (
          <PanelResizer
            className='absolute top-0 right-[calc(var(--details-panel-width)_-_4px)] bottom-0 z-[var(--z-dropdown)] hidden w-[8px] md:block'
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
          ref={ref}
          aria-label={open ? ariaLabel : undefined}
          aria-labelledby={open ? ariaLabelledBy : undefined}
          inert={!open || props.inert}
          className={cn(
            'absolute top-0 right-0 bottom-0 z-[var(--z-dropdown)] w-full overflow-hidden border-l bg-[var(--bg)] transition-transform duration-200 ease-out motion-reduce:transition-none md:w-[var(--details-panel-width)]',
            open ? 'translate-x-0 shadow-overlay' : 'translate-x-full',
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
