'use client'

import { type ComponentType, type ReactNode, useRef } from 'react'
import * as RadioGroup from '@radix-ui/react-radio-group'
import { cva } from 'class-variance-authority'
import { useScrollEdges } from '../../hooks/use-scroll-edges'
import { cn } from '../../lib/cn'
import { chipVariants } from '../chip/chip'
import { chipBorderShadowRing, chipFilledFillTokens, chipGeometryClass } from '../chip/chrome'
import { scrollFadeAttributes, scrollFadeXClass } from '../scroll-fade/scroll-fade'

/** The 30px chip geometry, including the inset around the segments. */
const SWITCH_CLASS = cn(
  chipGeometryClass,
  chipFilledFillTokens,
  'inline-flex w-fit max-w-full [scrollbar-width:none] gap-0 overflow-x-auto p-0.5 max-md:pointer-coarse:min-h-12 [&::-webkit-scrollbar]:hidden'
)

/**
 * The selected segment keeps its raised surface through hover and keyboard focus. At a
 * phone's 44px touch size its corners follow the track's (8px less the 2px inset), so the
 * taller segment stays nested in the track rather than reading as a box laid over it.
 */
const segmentVariants = cva(
  'h-full shrink-0 justify-center rounded-sm whitespace-nowrap max-md:pointer-coarse:rounded-md',
  {
    variants: {
      active: {
        true: `bg-[var(--surface-raised)] text-[var(--text-body)] ${chipBorderShadowRing} hover-hover:bg-[var(--surface-raised)]`,
        false:
          'text-[var(--text-muted)] hover-hover:bg-transparent hover-hover:text-[var(--text-body)]',
      },
    },
  }
)

/**
 * One segment in a {@link ChipSwitch}. `label` accepts a `ReactNode` so callers
 * can render colored accents (e.g. a discount badge) inline.
 */
interface ChipSwitchOption<T extends string = string> {
  /** The value associated with this option — passed to `onChange` on select. */
  value: T
  /** Visible label content; `ReactNode` allows inline badges or colored spans. */
  label: ReactNode
  /** Optional leading icon rendered before the label. */
  icon?: ComponentType<{ className?: string }>
  /** Disables this option without changing the current selection. */
  disabled?: boolean
}

/**
 * A radio group needs a name, as {@link ChipTabs} does: a visible label's id
 * (`aria-labelledby`, which a `ChipModalField type='custom'` render prop supplies) or an
 * `aria-label`.
 */
type ChipSwitchName =
  | { 'aria-label': string; 'aria-labelledby'?: string }
  | { 'aria-label'?: string; 'aria-labelledby': string }

/**
 * Props for {@link ChipSwitch}.
 */
type ChipSwitchProps<T extends string = string> = ChipSwitchName & {
  /** Ordered list of options to render as segments. */
  options: readonly ChipSwitchOption<T>[]
  /** Currently selected value. */
  value: T
  /** Invoked with the next selection when a segment is clicked. */
  onChange: (value: T) => void
  /** Disables every option while preserving the current selection. */
  disabled?: boolean
  /** A `ChipModalField`'s hint and validation wiring. */
  'aria-describedby'?: string
  'aria-required'?: boolean
  'aria-invalid'?: boolean
  /** Extra classes merged onto the outer container. */
  className?: string
}

/**
 * A segmented chip with the same 30px outer height as `ChipDropdown`: the one
 * control for picking one of a few values. Radix owns radio-group focus,
 * arrow-key selection, and disabled-option behavior.
 *
 * @example
 * <ChipSwitch
 *   aria-label='Billing period'
 *   value={view}
 *   onChange={setView}
 *   options={[
 *     { value: 'annual', label: <>Annual<Badge>-20%</Badge></> },
 *     { value: 'monthly', label: 'Monthly' },
 *   ]}
 * />
 */
export function ChipSwitch<T extends string>({
  options,
  value,
  onChange,
  disabled = false,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  'aria-required': ariaRequired,
  'aria-invalid': ariaInvalid,
  className,
}: ChipSwitchProps<T>) {
  const groupRef = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(groupRef, { axis: 'x' })
  return (
    <RadioGroup.Root
      ref={groupRef}
      {...scrollFadeAttributes(edges)}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        const option = options.find((entry) => entry.value === next)
        if (!disabled && option && !option.disabled) onChange(option.value)
      }}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      aria-required={ariaRequired}
      aria-invalid={ariaInvalid}
      className={cn(scrollFadeXClass, SWITCH_CLASS, className)}
    >
      {options.map((option) => {
        const Icon = option.icon
        const isActive = option.value === value
        return (
          <RadioGroup.Item
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            className={cn(
              chipVariants({ active: isActive }),
              segmentVariants({ active: isActive })
            )}
          >
            {Icon ? <Icon className='size-4 shrink-0 text-[var(--text-icon)]' /> : null}
            {option.label}
          </RadioGroup.Item>
        )
      })}
    </RadioGroup.Root>
  )
}
