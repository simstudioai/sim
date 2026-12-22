import type { ReactNode } from 'react'

interface WidgetProps {
  label: string
  /** One control on the title line's right, such as a range menu. */
  action?: ReactNode
  /** A figure under the title at the page header's size, such as a period's total. */
  figure?: string
  children: ReactNode
}

/**
 * A Home widget: its title set like a button's label, an optional figure and action, then its
 * content. Every widget is one height, so neighbors in the grid line up.
 */
export function Widget({ label, action, figure, children }: WidgetProps) {
  return (
    <section aria-label={label} className='flex h-[258px] min-w-0 flex-col gap-2'>
      <header className='flex shrink-0 items-start justify-between gap-2 px-2'>
        <div className='flex min-w-0 flex-col gap-0.5'>
          <h2 className='flex min-h-[30px] items-center text-sm text-[var(--text-primary)]'>
            {label}
          </h2>
          {figure !== undefined && (
            <p className='text-2xl font-medium tracking-[-0.02em] text-[var(--text-primary)] tabular-nums'>
              {figure}
            </p>
          )}
        </div>
        {action && <div className='flex min-h-[30px] shrink-0 items-center'>{action}</div>}
      </header>
      <div className='min-h-0 flex-1'>{children}</div>
    </section>
  )
}
