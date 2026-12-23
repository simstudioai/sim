import { Children, type ReactNode, useId } from 'react'
import { EmptyLine, sectionItemsClass } from '@sim/emcn'
import {
  SETTINGS_LIST_BODY_CLASS,
  SETTINGS_SECTION_CLASS,
} from '@/components/settings/settings-frame'
import { SettingsSectionHeader } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'

interface SettingsListProps {
  /** Omit when the list is the page's only section: the page title already names it. */
  title?: string
  /**
   * The muted line in place of the first row while there are none, such as `No API keys yet`.
   * Omit it only when the list always has rows or a load-more control follows in its place.
   */
  empty?: ReactNode
  /** Quiet buttons on the title's line that act on the whole list, such as `Add integration`. */
  actions?: ReactNode
  /**
   * A read failure, outside the card (in the app shell it paints nothing). The title and its
   * actions stay, rows still on screen stay below it, and the empty line never shows with it.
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
  const body = hasRows ? (
    <ul className={sectionItemsClass(layout)}>{children}</ul>
  ) : empty != null && status == null ? (
    <EmptyLine
      inset='row'
      className='in-data-[settings-frame]:min-h-10 in-data-[settings-frame]:px-2'
    >
      {empty}
    </EmptyLine>
  ) : null

  return (
    <section aria-labelledby={title ? headingId : undefined} className={SETTINGS_SECTION_CLASS}>
      <SettingsSectionHeader id={headingId} label={title} actions={actions} />
      {status}
      {body != null && <div className={SETTINGS_LIST_BODY_CLASS}>{body}</div>}
    </section>
  )
}
