'use client'

import * as LabelPrimitive from '@radix-ui/react-label'
import { cn } from '../../lib/cn'

interface LabelProps extends React.ComponentPropsWithoutRef<typeof LabelPrimitive.Root> {
  /**
   * Marks a field the form can't submit without: a muted `*` after the text, hidden from screen
   * readers. The caller sets `aria-required` on the control. Pass it only in a form that mixes
   * required and optional fields; a form whose every field is required marks none. Not combinable
   * with `asChild`, whose one child the marker would join.
   * @default false
   */
  required?: boolean
}

/**
 * EMCN Label component built on Radix UI Label primitive.
 *
 * @remarks
 * Provides consistent typography and styling for form labels.
 * Automatically handles disabled states through peer-disabled CSS.
 *
 * @param required - Appends the muted required-field `*`
 * @param className - Additional CSS classes to apply
 * @param props - Additional props passed to the Radix Label primitive
 * @returns The styled label element
 *
 * @example
 * ```tsx
 * <Label htmlFor="email">Email Address</Label>
 * ```
 */
function Label({ className, required = false, children, ...props }: LabelProps) {
  return (
    <LabelPrimitive.Root
      className={cn(
        'inline-flex items-center text-sm leading-none text-[var(--text-primary)] peer-disabled:cursor-not-allowed peer-disabled:opacity-40',
        className
      )}
      {...props}
    >
      {required ? (
        <>
          {children}
          <span aria-hidden className='ml-0.5 text-[var(--text-muted)]'>
            *
          </span>
        </>
      ) : (
        children
      )}
    </LabelPrimitive.Root>
  )
}

Label.displayName = LabelPrimitive.Root.displayName

export { Label }
