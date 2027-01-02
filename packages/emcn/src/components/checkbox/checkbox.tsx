'use client'

import * as React from 'react'
import * as CheckboxPrimitive from '@radix-ui/react-checkbox'
import { cva, type VariantProps } from 'class-variance-authority'
import { Check, Minus } from '../../icons'
import { cn } from '../../lib/cn'
import { focusRingOutsetClass } from '../chip/chrome'
import { useNotifyModalEdit } from '../modal/edits'

/**
 * Variant styles for the Checkbox component.
 * Controls size and visual style.
 *
 * @example
 * ```tsx
 * // Default checkbox
 * <Checkbox />
 *
 * // Small checkbox (for tables)
 * <Checkbox size="sm" />
 * ```
 */
const checkboxVariants = cva(
  [
    'relative peer flex shrink-0 cursor-pointer items-center justify-center rounded-sm border transition-colors',
    'border-[var(--switch-unchecked)] bg-transparent',
    'before:absolute before:inset-[-12px] before:content-[""]',
    focusRingOutsetClass,
    'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40',
    'data-[state=checked]:border-[var(--surface-primary)] data-[state=checked]:bg-[var(--surface-primary)]',
    'data-[state=indeterminate]:border-[var(--surface-primary)] data-[state=indeterminate]:bg-[var(--surface-primary)]',
    // Forced colours repaint the ink fill like the empty box; mark a set box with `Highlight`.
    'forced-colors:border-[ButtonText] forced-colors:data-[state=checked]:border-[Highlight] forced-colors:data-[state=checked]:bg-[Highlight] forced-colors:data-[state=indeterminate]:border-[Highlight] forced-colors:data-[state=indeterminate]:bg-[Highlight] forced-colors:data-[disabled]:border-[GrayText] forced-colors:data-[disabled]:data-[state=checked]:border-[GrayText] forced-colors:data-[disabled]:data-[state=checked]:bg-[GrayText] forced-colors:data-[disabled]:data-[state=indeterminate]:border-[GrayText] forced-colors:data-[disabled]:data-[state=indeterminate]:bg-[GrayText]',
  ].join(' '),
  {
    variants: {
      size: {
        sm: 'size-3.5',
        md: 'size-4',
      },
    },
    defaultVariants: {
      size: 'md',
    },
  }
)

/**
 * Variant styles for the Checkbox indicator icon.
 */
const checkboxIconVariants = cva('stroke-[3]', {
  variants: {
    size: {
      sm: 'size-2.5',
      md: 'size-3.5',
    },
  },
  defaultVariants: {
    size: 'md',
  },
})

interface CheckboxProps
  extends
    React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>,
    VariantProps<typeof checkboxVariants> {
  /** Shows the state without taking input, at full ink: a document's checklist, not an unavailable box. */
  readOnly?: boolean
}

/**
 * A checkbox component with size variants.
 *
 * @example
 * ```tsx
 * // Basic usage
 * <Checkbox checked={checked} onCheckedChange={setChecked} />
 *
 * // Small checkbox for tables
 * <Checkbox size="sm" checked={isSelected} onCheckedChange={handleSelect} />
 *
 * // With label
 * <div className="flex items-center gap-2">
 *   <Checkbox id="terms" />
 *   <Label htmlFor="terms">Accept terms</Label>
 * </div>
 * ```
 */
const Checkbox = React.memo(
  React.forwardRef<React.ElementRef<typeof CheckboxPrimitive.Root>, CheckboxProps>(
    ({ className, size, readOnly, disabled, onCheckedChange, ...props }, ref) => {
      const notifyModalEdit = useNotifyModalEdit()
      return (
        <CheckboxPrimitive.Root
          ref={ref}
          className={cn(
            checkboxVariants({ size }),
            readOnly && 'data-[disabled]:cursor-default data-[disabled]:opacity-100',
            className
          )}
          disabled={disabled || readOnly}
          onCheckedChange={(checked) => {
            onCheckedChange?.(checked)
            notifyModalEdit()
          }}
          {...props}
        >
          <CheckboxPrimitive.Indicator className='flex items-center justify-center text-[var(--text-inverse)] forced-colors:text-[HighlightText] forced-colors:data-[disabled]:text-[Canvas]'>
            {props.checked === 'indeterminate' ? (
              <Minus className={cn(checkboxIconVariants({ size }))} />
            ) : (
              <Check className={cn(checkboxIconVariants({ size }))} />
            )}
          </CheckboxPrimitive.Indicator>
        </CheckboxPrimitive.Root>
      )
    }
  )
)
Checkbox.displayName = CheckboxPrimitive.Root.displayName

export { Checkbox, checkboxVariants, checkboxIconVariants }
