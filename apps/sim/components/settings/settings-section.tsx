import { type ReactNode, useId } from 'react'
import { cn } from '@sim/emcn'
import {
  SETTINGS_ROWS_BODY_CLASS,
  SETTINGS_SECTION_ACTIONS_CLASS,
  SETTINGS_SECTION_CLASS,
  SETTINGS_SECTION_HEADER_CLASS,
  SETTINGS_SECTION_TITLE_CLASS,
} from '@/components/settings/settings-frame'

interface SettingsSectionHeaderProps {
  id: string
  /** Omit on a page's only list, where a title would repeat the page's own. */
  label?: ReactNode
  actions?: ReactNode
}

/**
 * The section's title line, shared by `SettingsSection` and `SettingsList`. In the frame a 32px
 * action overhangs the 24px title line by 4px each way, so it never pushes the title or card down.
 * Untitled, it keeps the line only for actions, pinned right.
 */
export function SettingsSectionHeader({ id, label, actions }: SettingsSectionHeaderProps) {
  if (label == null && actions == null) return null
  return (
    <div className={SETTINGS_SECTION_HEADER_CLASS}>
      {label != null && (
        <h2 id={id} className={SETTINGS_SECTION_TITLE_CLASS}>
          {label}
        </h2>
      )}
      {actions != null && (
        <div className={cn(SETTINGS_SECTION_ACTIONS_CLASS, label == null && 'ml-auto')}>
          {actions}
        </div>
      )}
    </div>
  )
}

interface SettingsSectionProps {
  /** Omit on a page's only section, where a title would name nothing the page does not. */
  label?: ReactNode
  /** Optional node rendered immediately to the right of the label (e.g. a field error). */
  headerAccessory?: ReactNode
  /** Controls pinned to the far right of the header row (e.g. a Select All chip). */
  actions?: ReactNode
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
  actions,
  children,
}: SettingsSectionProps) {
  const headingId = useId()
  return (
    <section
      aria-labelledby={label == null ? undefined : headingId}
      className={SETTINGS_SECTION_CLASS}
    >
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
        actions={actions}
      />
      <div className={SETTINGS_ROWS_BODY_CLASS}>{children}</div>
    </section>
  )
}
