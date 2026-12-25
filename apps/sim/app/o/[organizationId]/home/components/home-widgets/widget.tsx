import type { ReactNode } from 'react'
import { Section } from '@sim/emcn'

interface WidgetProps {
  label: ReactNode
  /** Controls on the title line's right, such as a range menu. */
  action?: ReactNode
  /** A figure under the title at the page header's size, such as a period's total. */
  figure?: string
  /** The one muted line where the content would be, when there is none. */
  empty?: ReactNode
  children?: ReactNode
}

/**
 * A Home widget: a flat section titled like every Home section (28px header, medium body ink), an
 * optional figure, then its content at its own height.
 */
export function Widget({ label, action, figure, empty, children }: WidgetProps) {
  return (
    <Section label={label} actions={action} empty={empty}>
      {figure !== undefined && (
        <p className='pl-2 text-2xl font-medium tracking-title text-[var(--text-primary)] tabular-nums'>
          {figure}
        </p>
      )}
      {children}
    </Section>
  )
}
