import type { ReactNode } from 'react'
import { Section } from '@sim/emcn'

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
 * A titled list of records on a settings page: an emcn `Section` of `ActivityRow`s whose hover
 * reaches 8px past the page column, so row text lines up with the rest of the page. A setting (a
 * switch, a select, a field) stays in a `SettingsSection`.
 */
export function SettingsList({
  title,
  empty,
  actions,
  status,
  layout,
  children,
}: SettingsListProps) {
  return (
    <div className='-mx-2'>
      <Section
        label={title}
        size='default'
        empty={empty}
        actions={actions}
        layout={layout}
        rows={status == null}
      >
        {status ?? children}
      </Section>
    </div>
  )
}
