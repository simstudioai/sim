import type { ReactNode } from 'react'
import { Section } from '@sim/emcn'

interface WidgetProps {
  label: string
  /** One control on the title line's right, such as a range menu. */
  action?: ReactNode
  /** A figure under the title at the page header's size, such as a period's total. */
  figure?: string
  children: ReactNode
}

/** A Home widget: a section titled like every Home section, an optional figure, then its content. */
export function Widget({ label, action, figure, children }: WidgetProps) {
  return (
    <Section label={label} size='default' actions={action}>
      {figure !== undefined && (
        <p className='pl-2 text-2xl font-medium tracking-[-0.02em] text-[var(--text-primary)] tabular-nums'>
          {figure}
        </p>
      )}
      {children}
    </Section>
  )
}
