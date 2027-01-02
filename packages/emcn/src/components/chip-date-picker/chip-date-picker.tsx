'use client'

import { type AriaAttributes, forwardRef, useContext, useId, useState } from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import { MENU_STYLES } from '#menu-styles'
import { OverlayPresence } from '../../hooks/use-overlay-presence'
import { cn } from '../../lib/cn'
import { Calendar, formatDateLabel, formatDateRangeLabel } from '../calendar/calendar'
import { ChipChevronDown } from '../chip/chevron'
import { chipVariants, TRIGGER_BORDER_CLASS } from '../chip/chip'
import { chipContentLabelClass } from '../chip/chrome'
import { InsideModalContext } from '../modal/modal'
import { OverflowText } from '../overflow-text/overflow-text'
import { POPOVER_ANIMATION_CLASSES } from '../popover/animation'

interface ChipDatePickerBaseProps {
  /**
   * Trigger chrome. `filled` (default) is the bordered field chip with the owned
   * chevron; `ghost` is the bare toolbar pill — no border, no chevron — for
   * visual parity with neighboring `Chip` buttons.
   */
  variant?: 'filled' | 'ghost'
  /**
   * Overrides the trigger text, e.g. a calendar period label ("June 2026") whose
   * granularity differs from the selected value.
   */
  label?: string
  /** Shown in the trigger when nothing is selected. */
  placeholder?: string
  /** Aligns the calendar popover relative to the trigger. */
  align?: 'start' | 'center' | 'end'
  /** Disables the trigger. */
  disabled?: boolean
  /** Stretch the trigger to fill its container (mirrors `Chip`'s `fullWidth`). */
  fullWidth?: boolean
  /**
   * A `ghost` trigger that leads or ends its row: its label sits on the content edge and its hover
   * pill reaches past (see `Chip`). A filled trigger keeps its box on the line.
   */
  edge?: 'start' | 'end'
  /** Forwarded class for the trigger button. */
  className?: string
  /** Controls the calendar popover, such as to open it when a filter's "Custom range" is chosen. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /**
   * Today's calendar day (`YYYY-MM-DD`) in the caller's effective timezone;
   * defaults to the runtime's local day (mirrors `Calendar`'s `today`).
   */
  today?: string
  /** Id for the trigger button. Needed to reference it from `aria-labelledby`. */
  id?: string
  /**
   * Ids of the elements naming the trigger. Because `aria-labelledby` REPLACES
   * the name derived from the trigger's contents, include the trigger's own id
   * alongside the external label's — `\`${labelId} ${triggerId}\`` — or the
   * picked date is dropped from the accessible name.
   */
  'aria-labelledby'?: string
  /** Required state announced through the trigger's accessible description. */
  'aria-required'?: AriaAttributes['aria-required']
  /** Validation state announced through the trigger's accessible description. */
  'aria-invalid'?: AriaAttributes['aria-invalid']
  /** Hint and error descriptions supplied by the enclosing field. */
  'aria-describedby'?: AriaAttributes['aria-describedby']
}

interface ChipDatePickerSingleProps extends ChipDatePickerBaseProps {
  mode?: 'single'
  /** Selected date as a `YYYY-MM-DD` string. */
  value?: string
  /** Called with the picked date in `YYYY-MM-DD` format. */
  onChange?: (value: string) => void
  /** Adds a time-of-day field, emitting `YYYY-MM-DDTHH:mm`; the popover stays open while it is set. */
  showTime?: boolean
  /** Label beside the time field when `showTime` is set. Defaults to `Time`. */
  timeLabel?: string
}

interface ChipDatePickerRangeProps extends ChipDatePickerBaseProps {
  mode: 'range'
  /** Range start as a `YYYY-MM-DD` (or `YYYY-MM-DDTHH:mm`) string. */
  startDate?: string
  /** Range end as a `YYYY-MM-DD` (or `YYYY-MM-DDTHH:mm`) string. */
  endDate?: string
  /** Adds start/end time-of-day inputs; emits `YYYY-MM-DDTHH:mm` bounds. */
  showTime?: boolean
  /** Called on Apply with the ordered range bounds. */
  onRangeChange: (start: string, end: string) => void
  /** Called on Clear, so a committed range can be dropped by whoever owns it. */
  onClear?: () => void
}

type ChipDatePickerProps = ChipDatePickerSingleProps | ChipDatePickerRangeProps

/**
 * Date counterpart to {@link ChipDropdown} — a chip-styled trigger that opens a
 * {@link Calendar} in a popover. The default `filled` trigger reuses
 * `chipVariants` (filled + border) and the owned chevron for visual parity with
 * the other chip field controls; `ghost` renders the bare toolbar pill instead.
 *
 * `mode='single'` (default) commits on day click; with `showTime` it also emits the
 * time of day and stays open while it is set. `mode='range'` opens the
 * range calendar — start/end staged behind Clear/Cancel/Apply, with optional
 * time-of-day inputs — and commits via `onRangeChange`.
 *
 * @example
 * <ChipDatePicker value={value} onChange={setValue} placeholder='Select date' fullWidth />
 *
 * @example
 * <ChipDatePicker mode='range' startDate={from} endDate={to} showTime onRangeChange={apply} />
 */
const ChipDatePicker = forwardRef<HTMLButtonElement, ChipDatePickerProps>(
  function ChipDatePicker(props, ref) {
    const {
      variant = 'filled',
      label,
      placeholder = props.mode === 'range' ? 'Select date range' : 'Select date',
      align = 'start',
      disabled,
      fullWidth,
      edge,
      className,
      id,
      'aria-labelledby': ariaLabelledBy,
      'aria-required': ariaRequired,
      'aria-invalid': ariaInvalid,
      'aria-describedby': ariaDescribedBy,
    } = props

    /**
     * A button takes no `aria-required`/`aria-invalid`, so the field's state is
     * announced through a visually hidden description instead, as `ChipDropdown` does.
     */
    const fieldStateId = useId()
    const fieldState = [
      (ariaRequired === true || ariaRequired === 'true') && 'Required.',
      ariaInvalid && ariaInvalid !== 'false' && 'Invalid date.',
    ]
      .filter(Boolean)
      .join(' ')
    const describedBy = [ariaDescribedBy, fieldState && fieldStateId].filter(Boolean).join(' ')

    /**
     * Inside a modal dialog the calendar must be modal too: a non-modal popover
     * portaled to `body` inherits the dialog's `pointer-events: none` body lock
     * and cannot be clicked. Outside dialogs it stays non-modal.
     */
    const insideModal = useContext(InsideModalContext)
    const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
    const open = props.open ?? uncontrolledOpen
    const setOpen = (next: boolean) => {
      setUncontrolledOpen(next)
      props.onOpenChange?.(next)
    }

    /**
     * A filter menu that opens this calendar under control ("Custom range") returns focus to its
     * own trigger as it closes, after the calendar has opened; that focus move must not dismiss it.
     * A click outside or Escape still does. An uncontrolled picker closes when focus leaves.
     */
    const keepOpenOnFocusReturn =
      props.open === undefined ? undefined : (event: Event) => event.preventDefault()

    const triggerText =
      label ??
      (props.mode === 'range'
        ? formatDateRangeLabel(props.startDate, props.endDate)
        : formatDateLabel(props.value))

    return (
      <PopoverPrimitive.Root open={open} onOpenChange={setOpen} modal={insideModal}>
        <PopoverPrimitive.Trigger asChild disabled={disabled}>
          <button
            ref={ref}
            id={id}
            type='button'
            disabled={disabled}
            aria-labelledby={ariaLabelledBy}
            aria-describedby={describedBy || undefined}
            className={cn(
              variant === 'ghost'
                ? chipVariants({ fullWidth, edge })
                : cn(chipVariants({ variant: 'filled', fullWidth }), TRIGGER_BORDER_CLASS),
              className
            )}
          >
            <OverflowText
              label={triggerText || placeholder}
              className={cn(
                chipContentLabelClass,
                'flex-1',
                !triggerText && 'text-[var(--text-muted)]'
              )}
              focusTarget='nearest-interactive'
            />
            {variant === 'filled' && <ChipChevronDown />}
          </button>
        </PopoverPrimitive.Trigger>
        {fieldState && (
          <span id={fieldStateId} className='sr-only'>
            {fieldState}
          </span>
        )}
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            align={align}
            sideOffset={6}
            collisionPadding={8}
            onFocusOutside={keepOpenOnFocusReturn}
            data-native-surface-overlay=''
            className={cn(
              POPOVER_ANIMATION_CLASSES,
              MENU_STYLES.surface,
              'z-[var(--z-popover)] origin-[var(--radix-popover-content-transform-origin)]'
            )}
          >
            <OverlayPresence />
            {props.mode === 'range' ? (
              <Calendar
                mode='range'
                startDate={props.startDate}
                endDate={props.endDate}
                today={props.today}
                showTime={props.showTime}
                onRangeChange={(start, end) => {
                  props.onRangeChange(start, end)
                  setOpen(false)
                }}
                onCancel={() => setOpen(false)}
                onClear={props.onClear}
              />
            ) : (
              <Calendar
                value={props.value}
                today={props.today}
                showTime={props.showTime}
                timeLabel={props.timeLabel}
                onChange={(next) => {
                  props.onChange?.(next)
                  if (!props.showTime) setOpen(false)
                }}
              />
            )}
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    )
  }
)

ChipDatePicker.displayName = 'ChipDatePicker'

export { ChipDatePicker }
