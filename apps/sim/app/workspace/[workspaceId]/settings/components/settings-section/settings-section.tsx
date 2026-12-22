import type { ReactNode } from 'react'
import { Section } from '@sim/emcn'

interface SettingsSectionProps {
  label: ReactNode
  /** Optional node rendered immediately to the right of the label (e.g. an info tooltip). */
  headerAccessory?: ReactNode
  /** Optional control pinned to the far right of the header row (e.g. a Select All chip). */
  action?: ReactNode
  children: ReactNode
}

/**
 * Labeled section primitive: the emcn `Section` header (the same one a `SettingsList` uses), then
 * the body 8px below it. No divider: sections separate by the page column's block gap.
 */
export function SettingsSection({
  label,
  headerAccessory,
  action,
  children,
}: SettingsSectionProps) {
  return (
    <div className='-mx-2'>
      <Section
        label={
          headerAccessory == null ? (
            label
          ) : (
            <span className='flex items-center gap-2'>
              {label}
              {headerAccessory}
            </span>
          )
        }
        size='default'
        actions={action}
        rows={false}
      >
        <div className='flex min-w-0 flex-col px-2'>{children}</div>
      </Section>
    </div>
  )
}
