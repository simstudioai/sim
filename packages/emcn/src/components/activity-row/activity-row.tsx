'use client'

import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { useRender } from '@base-ui/react/use-render'
import Link from 'next/link'
import { ActivityBody } from '#emcn/components/activity-row/activity-body'
import styles from '#emcn/components/activity-row/activity-row.module.css'
import { AvatarGroup } from '#emcn/components/avatar/avatar'
import { CountedLabel } from '#emcn/components/overflow-text/counted-label'
import { OverflowText } from '#emcn/components/overflow-text/overflow-text'

interface ActivityRowProps {
  onNavigate?: ComponentProps<typeof Link>['onNavigate']
  leading?: ReactNode
  title: string
  count?: number
  detail?: string
  detailContent?: ReactNode
  detailLead?: string
  /** Lets the detail take more lines, for a sentence a touch screen has no tooltip to finish. */
  wrapDetail?: boolean
  disabled?: boolean
  /** `comfortable` for a settings list, where each row is a resource rather than a line of activity. */
  density?: 'regular' | 'comfortable'
}

/**
 * A row is selectable (it opens something, and lights up on hover) or non-selectable (L347). Only a
 * non-selectable row holds buttons on its right (L451), friendliest last (L453).
 */
type ActivityTarget =
  | { href: string; onOpen?: never; render?: never; readOnly?: never; actions?: never }
  | { href?: never; onOpen: () => void; render?: never; readOnly?: never; actions?: never }
  /** The row's own link, for a destination whose navigation carries a guard. */
  | { href?: never; onOpen?: never; render: ReactElement; readOnly?: never; actions?: never }
  /** A row that opens nothing: a page's own subject, or a source this deployment does not offer. */
  | { href?: never; onOpen?: never; render?: never; readOnly: true; actions?: ReactNode }

type ActivityMetadata =
  | {
      textMetadata?: string
      /** A glyph held beside `textMetadata`, such as a running spinner. */
      metadataLeading?: ReactNode
      people?: never
    }
  | { textMetadata?: never; metadataLeading?: never; people: ComponentProps<typeof AvatarGroup> }

interface RenderedRowProps {
  render: ReactElement
  rowDensity: ActivityRowProps['density']
  children: ReactNode
}

function RenderedRow({ render, rowDensity, children }: RenderedRowProps) {
  return useRender({
    render,
    props: { className: styles.row, 'data-density': rowDensity, children },
  })
}

/**
 * The activity row (docs/platform-brief.md L143, L329): the mark on the title's line, the title over
 * its detail `--gap-text` apart, and trailing text, people or buttons centered against both lines.
 * The org dropdown's overview, Email, Connect's apps and every details page's subject use it.
 */
export function ActivityRow({
  onNavigate,
  leading,
  title,
  count,
  detail,
  detailContent,
  detailLead,
  wrapDetail,
  textMetadata,
  metadataLeading,
  people,
  disabled = false,
  density = 'regular',
  onOpen,
  href,
  render,
  readOnly,
  actions,
}: ActivityRowProps & ActivityTarget & ActivityMetadata) {
  const content = (
    <>
      <ActivityBody leading={leading}>
        <span className={styles.title}>
          <CountedLabel label={title} count={count} />
        </span>
        {(detail || detailContent) && (
          <span className={styles.detail}>
            {wrapDetail ? (
              (detailContent ?? detail)
            ) : (
              <OverflowText text={detailLead ? `${detailLead} ${detail ?? ''}` : (detail ?? '')}>
                {detailLead && (
                  <>
                    <strong>{detailLead}</strong>{' '}
                  </>
                )}
                {detailContent ?? detail}
              </OverflowText>
            )}
          </span>
        )}
      </ActivityBody>
      {(textMetadata || people) && (
        <span className={styles.meta}>
          {metadataLeading}
          {textMetadata}
          {people && (
            <AvatarGroup people={people.people} total={people.total} label={people.label} />
          )}
        </span>
      )}
      {actions && <span className={styles.actions}>{actions}</span>}
    </>
  )
  return (
    <li className={styles.entry}>
      {readOnly ? (
        <div className={styles.row} data-density={density} data-read-only>
          {content}
        </div>
      ) : render ? (
        <RenderedRow render={render} rowDensity={density}>
          {content}
        </RenderedRow>
      ) : href !== undefined && !disabled ? (
        <Link href={href} className={styles.row} data-density={density} onNavigate={onNavigate}>
          {content}
        </Link>
      ) : (
        <button
          type='button'
          className={styles.row}
          data-density={density}
          onClick={onOpen}
          disabled={disabled}
        >
          {content}
        </button>
      )}
    </li>
  )
}
