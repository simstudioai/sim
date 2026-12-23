'use client'

import { type ComponentType, type ReactNode, useRef } from 'react'
import * as RadioGroup from '@radix-ui/react-radio-group'
import { useScrollEdges } from '../../hooks/use-scroll-edges'
import { cn } from '../../lib/cn'
import { segmentedControlClass, segmentedControlItemVariants } from '../chip/segmented-control'
import { scrollFadeAttributes, scrollFadeXClass } from '../scroll-fade/scroll-fade'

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
export type ChipSwitchProps<T extends string = string> = ChipSwitchName & {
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
      className={cn(scrollFadeXClass, segmentedControlClass, className)}
    >
      {options.map((option) => {
        const Icon = option.icon
        const isActive = option.value === value
        return (
          <RadioGroup.Item
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            className={cn(segmentedControlItemVariants({ active: isActive }))}
          >
            {Icon ? <Icon className='size-4 shrink-0 text-[var(--text-icon)]' /> : null}
            {option.label}
          </RadioGroup.Item>
        )
      })}
    </RadioGroup.Root>
  )
}
