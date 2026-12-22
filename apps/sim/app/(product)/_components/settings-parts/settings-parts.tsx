'use client'

import { type ReactNode, useContext } from 'react'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { DirectoryBack } from '@/app/(product)/_components/resource-directory/resource-directory'
import {
  SettingsHeaderSlotContext,
  useSettingsHeading,
} from '@/app/(product)/_components/settings-parts/settings-heading'
import styles from '@/app/(product)/_components/settings-parts/settings-parts.module.css'

interface ChildrenProps {
  children: ReactNode
}

/** The sections of one settings page, in reading order. */
export function SectionStack({ children }: ChildrenProps) {
  return <div className={styles.stack}>{children}</div>
}

/** Labeled fields inside a settings surface. */
export function FieldStack({ children }: ChildrenProps) {
  return <div className={styles.fields}>{children}</div>
}

/** Controls that stop accepting input together while a save is underway. */
export function FormFieldset({ disabled, children }: ChildrenProps & { disabled: boolean }) {
  return (
    <fieldset className={styles.fieldset} disabled={disabled}>
      {children}
    </fieldset>
  )
}

interface SectionToolbarProps {
  /** Takes the free width: a status line or summary. */
  grow?: ReactNode
  children?: ReactNode
}

/** A section's status and actions on one row. A list's search, filters and sort go in `ControlBar`. */
export function SectionToolbar({ grow, children }: SectionToolbarProps) {
  return (
    <div className={styles.toolbar}>
      {grow && <div className={styles.toolbarGrow}>{grow}</div>}
      {children && <div className={styles.toolbarEnd}>{children}</div>}
    </div>
  )
}

/** Adjacent buttons in the page flow. */
export function ActionRow({ children }: ChildrenProps) {
  return <div className={styles.actions}>{children}</div>
}

/** A supporting sentence under a control or heading. */
export function Muted({ children }: ChildrenProps) {
  return (
    <p className={styles.muted} data-type='T043'>
      {children}
    </p>
  )
}

/** Sibling rows that are not a list of links, at the list gap. */
export function RowStack({ children }: ChildrenProps) {
  return <div className={styles.rows}>{children}</div>
}

/** Machine-formatted text such as a JSON value or a DNS record, kept verbatim. */
export function Preformatted({ children }: ChildrenProps) {
  return (
    <pre className={styles.pre} data-type='T007'>
      {children}
    </pre>
  )
}

interface ResourceListProps extends ChildrenProps {
  /** The list's accessible name, where no heading names it. */
  label?: string
}

/**
 * The list element `ActivityRow` rows sit in. It bleeds through `PageOverflow`, so a row's hover
 * fill reaches past the column while its text keeps the column's edge.
 */
export function ResourceList({ label, children }: ResourceListProps) {
  return (
    <PageOverflow>
      <ul className={styles.list} aria-label={label}>
        {children}
      </ul>
    </PageOverflow>
  )
}

interface DetailHeaderContent {
  title: string
  description?: string
  children?: ReactNode
}

type DetailHeaderProps = DetailHeaderContent &
  ({ backHref: string; onBack?: never } | { onBack: () => void; backHref?: never })

/**
 * A sub-view's way back, title and actions. It takes the place of the page's `SettingsPageHeader`,
 * so it renders the page's heading, and its Back is the page frame's, so every view reads Back. Its
 * actions, the sub-view's `SettingsSaveBar` among them, sit top right beside the title.
 */
export function DetailHeader({
  backHref,
  onBack,
  title,
  description,
  children,
}: DetailHeaderProps) {
  const heading = useSettingsHeading()
  const slot = useContext(SettingsHeaderSlotContext)
  return (
    <header ref={slot?.attachSubview} className={styles.detailHeader}>
      {backHref ? <DirectoryBack href={backHref} /> : onBack && <DirectoryBack onBack={onBack} />}
      <PageOverflow>
        <div className={styles.detailTitleRow}>
          <div className={styles.detailTitle}>
            {heading.level === 'h1' ? (
              <h1 id={heading.id} data-type='T084'>
                {title}
              </h1>
            ) : (
              <h2 id={heading.id} data-type='T084'>
                {title}
              </h2>
            )}
            {description && (
              <p className={styles.muted} data-type='T043'>
                {description}
              </p>
            )}
          </div>
          <div ref={slot?.attach} className={styles.headerActions}>
            {children}
          </div>
        </div>
      </PageOverflow>
    </header>
  )
}
