'use client'

import type { ReactNode } from 'react'
import { cn, focusRingClass, OverflowText } from '@sim/emcn'
import { SettingsGuardedLink } from '@/components/settings/settings-guarded-link'

const ROW_CLASS = cn(
  'flex min-h-11 items-center gap-2 rounded-lg px-2 text-left transition-colors md:h-7.5 md:min-h-0 hover-hover:bg-[var(--surface-hover)]',
  focusRingClass
)

type HomeActionRowProps = {
  /** A 16px mark before the label. */
  icon: ReactNode
  label: string
  /** A finished step: muted, and announced as done. */
  done?: boolean
} & ({ href: string; onClick?: never } | { onClick: () => void; href?: never })

/**
 * One of Home's action rows (a suggested action, a Get started step): 30px, the row hover tint, a
 * mark and a one-line label. A row with `href` is a link, otherwise a button.
 */
export function HomeActionRow({ icon, label, done = false, href, onClick }: HomeActionRowProps) {
  const content = (
    <>
      {icon}
      <OverflowText
        label={label}
        className={cn(
          'flex-1 text-sm',
          done ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
        )}
        focusTarget='nearest-interactive'
      />
      {done && <span className='sr-only'> (done)</span>}
    </>
  )
  if (href !== undefined) {
    return (
      <SettingsGuardedLink href={href} className={ROW_CLASS}>
        {content}
      </SettingsGuardedLink>
    )
  }
  return (
    <button type='button' onClick={onClick} className={ROW_CLASS}>
      {content}
    </button>
  )
}
