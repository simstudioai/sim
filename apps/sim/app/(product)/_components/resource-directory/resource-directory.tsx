'use client'

import { type DragEvent, type MouseEventHandler, type ReactNode, type Ref, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { PageColumn, PageOverflow } from '@sim/emcn-platform/page-column'
import styles from '@/app/(product)/_components/resource-directory/resource-directory.module.css'

interface DirectoryContentProps {
  children: ReactNode
}

/**
 * The page layout Connect and the workspace pages share (docs/platform-brief.md L363–383): page-x and
 * page-y from the registry, as Home has, and every block `--gap-block` apart.
 */
export function DirectoryPage({ children }: DirectoryContentProps) {
  return (
    <PageColumn>
      <main className={styles.page}>{children}</main>
    </PageColumn>
  )
}

interface DirectoryHeadingProps {
  title: string
  description?: string
  leading?: ReactNode
  action?: ReactNode
  titleRef?: Ref<HTMLHeadingElement>
  children?: ReactNode
}

/** A page's header and description, set exactly as Home's greeting is (L363). */
export function DirectoryHeading({
  title,
  description,
  leading,
  action,
  titleRef,
  children,
}: DirectoryHeadingProps) {
  return (
    <header className={styles.heading}>
      <div className={styles.identity}>
        {leading && <span className={styles.mark}>{leading}</span>}
        <div className={styles.copy}>
          <h1 ref={titleRef} tabIndex={titleRef ? -1 : undefined} className={styles.title}>
            {title}
          </h1>
          {description && <p className={styles.description}>{description}</p>}
          {children}
        </div>
      </div>
      {action && <div className={styles.action}>{action}</div>}
    </header>
  )
}

/** Lets dragged items land on where Back goes, such as rows moved up into a folder's parent. */
export interface DirectoryBackDrop {
  accepts: (event: DragEvent<HTMLElement>) => boolean
  onDrop: (event: DragEvent<HTMLElement>) => void
}

type DirectoryBackProps =
  | {
      href: string
      /** Runs before the link navigates; `event.preventDefault()` keeps the page in place. */
      onNavigate?: MouseEventHandler<HTMLButtonElement>
      drop?: DirectoryBackDrop
      onBack?: never
    }
  | { onBack: () => void; href?: never; onNavigate?: never; drop?: never }

/**
 * A details page's way back (L405): a button reading "Back" at the page's top left, its icon on the
 * text edge as a button beside text is (L161). With `drop`, rows dragged onto it move to where it
 * goes, as they did onto that location's breadcrumb.
 */
export function DirectoryBack({ href, onNavigate, onBack, drop }: DirectoryBackProps) {
  const [dropTarget, setDropTarget] = useState(false)
  return (
    <PageOverflow>
      <nav aria-label='Back' className={styles.back}>
        <span
          className={styles.backDrop}
          data-drop-target={dropTarget || undefined}
          onDragOver={
            drop &&
            ((event) => {
              if (!drop.accepts(event)) return
              event.preventDefault()
              setDropTarget(true)
            })
          }
          onDragLeave={drop && (() => setDropTarget(false))}
          onDrop={
            drop &&
            ((event) => {
              setDropTarget(false)
              if (!drop.accepts(event)) return
              event.preventDefault()
              drop.onDrop(event)
            })
          }
        >
          <Button href={href} iconLeft='I093' onClick={onNavigate ?? onBack}>
            Back
          </Button>
        </span>
      </nav>
    </PageOverflow>
  )
}

interface DirectorySubjectProps {
  leading: ReactNode
  title: string
  detail?: string
  /** Buttons on the right, most destructive first and friendliest last (L451–453). */
  actions?: ReactNode
}

/**
 * A details page's subject (L407, L431): a non-selectable activity row with its icon, name and
 * description, `--gap-block` below Back, its actions on the right.
 */
export function DirectorySubject({ leading, title, detail, actions }: DirectorySubjectProps) {
  return (
    <PageOverflow>
      <ul className={styles.subject} aria-label={title}>
        <ActivityRow readOnly leading={leading} title={title} detail={detail} actions={actions} />
      </ul>
    </PageOverflow>
  )
}
