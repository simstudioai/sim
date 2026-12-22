import { Children, type ReactNode, useId } from 'react'
import {
  SETTINGS_LIST_BODY_CLASS,
  SETTINGS_SECTION_CLASS,
} from '@/components/settings/settings-frame'
import { SettingsSectionHeader } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'

const LIST_CLASS = 'm-0 flex min-w-0 flex-col gap-0.5 p-0'
const COLUMNS_CLASS =
  'm-0 grid min-w-0 grid-cols-1 gap-x-4 gap-y-0.5 p-0 @min-[40rem]/section:grid-cols-2'

interface SettingsListProps {
  title: string
  /**
   * The muted line in place of the first row while there are none, such as `No API keys yet`.
   * Omit it only when the list always has rows or a load-more control follows in its place.
   */
  empty?: ReactNode
  /** Quiet buttons on the title's line that act on the whole list, such as `Add integration`. */
  actions?: ReactNode
  /**
   * A notice in place of the rows, such as a read failure with its retry. The title and its
   * actions stay, so the list keeps its place while it cannot show rows.
   */
  status?: ReactNode
  /** `columns` lays the rows in two once the column is wide enough. */
  layout?: 'list' | 'columns'
  /**
   * `ActivityRow`s: a selectable one that opens its record (no trailing arrow or menu; its
   * actions live on the record), or a read-only one holding the record's buttons on its right.
   */
  children?: ReactNode
}

/**
 * A titled list of records. On a settings page its `ActivityRow`s sit in the section's bordered
 * card, row text 20px in, level with a settings row's label; in a dialog or side panel the list is
 * flat and its hover reaches 8px past the column (see `@/components/settings/settings-frame`).
 * A setting (a switch, a select, a field) stays in a `SettingsSection`.
 */
export function SettingsList({
  title,
  empty,
  actions,
  status,
  layout = 'list',
  children,
}: SettingsListProps) {
  const headingId = useId()
  const hasRows = Children.toArray(children).length > 0
  const body =
    status ??
    (hasRows ? (
      <ul className={layout === 'columns' ? COLUMNS_CLASS : LIST_CLASS}>{children}</ul>
    ) : empty != null ? (
      <p className='m-0 flex h-[30px] items-center pl-2 text-sm text-[var(--text-muted)] in-data-[settings-frame]:h-10 in-data-[settings-frame]:px-2'>
        {empty}
      </p>
    ) : null)

  return (
    <section aria-labelledby={headingId} className={SETTINGS_SECTION_CLASS}>
      <SettingsSectionHeader id={headingId} label={title} actions={actions} />
      {body != null && <div className={SETTINGS_LIST_BODY_CLASS}>{body}</div>}
    </section>
  )
}
