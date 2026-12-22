import type { ReactNode } from 'react'

interface SettingsSectionProps {
  label: ReactNode
  /** Optional node rendered immediately to the right of the label (e.g. an info tooltip). */
  headerAccessory?: ReactNode
  /** Optional control pinned to the far right of the header row (e.g. a Select All chip). */
  action?: ReactNode
  children: ReactNode
}

/**
 * Labeled section primitive: a muted label, then the body content 8px below it.
 * No divider: sections separate by the page column's block gap.
 */
export function SettingsSection({
  label,
  headerAccessory,
  action,
  children,
}: SettingsSectionProps) {
  return (
    <section className='flex flex-col'>
      <div className='mb-2 flex items-center gap-2 pl-0.5'>
        <span className='text-sm text-[var(--text-muted)]'>{label}</span>
        {headerAccessory}
        {action && <div className='ml-auto'>{action}</div>}
      </div>
      {children}
    </section>
  )
}
