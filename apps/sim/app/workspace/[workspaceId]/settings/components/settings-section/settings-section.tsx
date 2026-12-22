import { type ReactNode, useId } from 'react'
import {
  SETTINGS_ROWS_BODY_CLASS,
  SETTINGS_SECTION_CLASS,
  SETTINGS_SECTION_HEADER_CLASS,
  SETTINGS_SECTION_TITLE_CLASS,
} from '@/components/settings/settings-frame'

interface SettingsSectionHeaderProps {
  id: string
  label: ReactNode
  actions?: ReactNode
}

/** The section's title line, shared by `SettingsSection` and `SettingsList`. */
export function SettingsSectionHeader({ id, label, actions }: SettingsSectionHeaderProps) {
  return (
    <div className={SETTINGS_SECTION_HEADER_CLASS}>
      <h2 id={id} className={SETTINGS_SECTION_TITLE_CLASS}>
        {label}
      </h2>
      {actions != null && <div className='flex items-center gap-2'>{actions}</div>}
    </div>
  )
}

interface SettingsSectionProps {
  label: ReactNode
  /** Optional node rendered immediately to the right of the label (e.g. an info tooltip). */
  headerAccessory?: ReactNode
  /** Optional control pinned to the far right of the header row (e.g. a Select All chip). */
  action?: ReactNode
  children: ReactNode
}

/**
 * A titled group of settings. On a settings page the title sits 12px above a bordered card that
 * holds the rows 24px apart; in a dialog or side panel it is flat, the body 8px under a muted
 * header (see `@/components/settings/settings-frame`).
 */
export function SettingsSection({
  label,
  headerAccessory,
  action,
  children,
}: SettingsSectionProps) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={SETTINGS_SECTION_CLASS}>
      <SettingsSectionHeader
        id={headingId}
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
        actions={action}
      />
      <div className={SETTINGS_ROWS_BODY_CLASS}>{children}</div>
    </section>
  )
}
