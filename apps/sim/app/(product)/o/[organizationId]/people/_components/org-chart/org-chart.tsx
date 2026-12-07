'use client'

import { type KeyboardEvent, type Ref, useId, useLayoutEffect, useRef } from 'react'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { Icon } from '@sim/emcn/icon'
import { ContextMenu, Menu, type MenuAction } from '@sim/emcn/menu'
import { OverflowText } from '@sim/emcn/overflow-text'
import { Pagination } from '@sim/emcn/pagination'
import type { ChartBranch, Person, PersonSummary } from '@/app/(product)/_lib/shared/people'
import { plural } from '@/app/(product)/_lib/shared/plural'
import styles from '@/app/(product)/o/[organizationId]/people/_components/org-chart/org-chart.module.css'

/** Where a person sits in the branch, which is also how the arrow keys move between them. */
type NodeLevel = 'manager' | 'focus' | 'report'

interface PersonLinks {
  /** The person's profile, carrying this view so its Back returns here. */
  profileHref: (memberId: string) => string
  /** An absolute link to the chart centered on the person. */
  chartUrl: (memberId: string) => string
}

function personActions(
  person: PersonSummary,
  links: PersonLinks,
  copy: (text: string) => Promise<boolean>
): MenuAction[] {
  return [
    { id: 'profile', label: 'View profile', href: links.profileHref(person.memberId) },
    { id: 'link', label: 'Copy link', onSelect: () => void copy(links.chartUrl(person.memberId)) },
    { id: 'email', label: 'Copy email', onSelect: () => void copy(person.email) },
  ]
}

interface ChartNodeProps {
  person: PersonSummary
  level: Exclude<NodeLevel, 'focus'>
  index: number
  links: PersonLinks
  onFocus: (memberId: string) => void
  department?: string | null
  reportCount?: number
}

/**
 * Someone beside the person in focus: their manager or one of their reports. Choosing them moves the
 * chart's focus to them; a secondary click offers their profile and their details to copy.
 */
function ChartNode({
  person,
  level,
  index,
  links,
  onFocus,
  department,
  reportCount = 0,
}: ChartNodeProps) {
  const { copy } = useClipboard()
  const detail = person.title || person.email
  return (
    <ContextMenu
      label={`Actions for ${person.name}`}
      actions={() => personActions(person, links, copy)}
    >
      <button
        type='button'
        className={styles.node}
        data-chart-node={level}
        data-index={index}
        onClick={() => onFocus(person.memberId)}
      >
        <span className={styles.nodeMarks}>
          <Avatar name={person.name} src={person.image ?? undefined} decorative />
          {reportCount > 0 && (
            <span className={styles.count} data-type='T052'>
              <Icon name='I133' />
              <span aria-hidden='true'>{reportCount}</span>
              <span data-visually-hidden=''>{plural(reportCount, 'report')}</span>
            </span>
          )}
        </span>
        <span className={styles.copy}>
          <span className={styles.name} data-type='T043'>
            <OverflowText text={person.name}>{person.name}</OverflowText>
          </span>
          <span className={styles.muted} data-type='T043'>
            <OverflowText text={detail}>{detail}</OverflowText>
          </span>
          {department && (
            <span className={styles.muted} data-type='T052'>
              <OverflowText text={department}>{department}</OverflowText>
            </span>
          )}
        </span>
      </button>
    </ContextMenu>
  )
}

interface FocusCardProps {
  person: Person
  totalReports: number
  links: PersonLinks
  headingRef: Ref<HTMLHeadingElement>
}

/** The person the chart is centered on: who they are, where they sit, and the way to their profile. */
function FocusCard({ person, totalReports, links, headingRef }: FocusCardProps) {
  const { copy } = useClipboard()
  const headingId = useId()
  const detail = person.title || person.email
  const place = [person.department, person.location].filter(Boolean).join(' · ')
  return (
    <article className={styles.focus} aria-labelledby={headingId}>
      <div className={styles.focusMarks}>
        <Avatar name={person.name} src={person.image ?? undefined} size='row' decorative />
        <Menu
          label={`Actions for ${person.name}`}
          icon='I108'
          align='end'
          actions={() => personActions(person, links, copy).slice(1)}
        />
      </div>
      <div className={styles.copy}>
        <h2
          ref={headingRef}
          id={headingId}
          className={styles.focusName}
          data-chart-node='focus'
          data-type='T084'
          tabIndex={-1}
        >
          <OverflowText text={person.name}>{person.name}</OverflowText>
        </h2>
        <p className={styles.muted} data-type='T043'>
          <OverflowText text={detail}>{detail}</OverflowText>
        </p>
        {place && (
          <p className={styles.muted} data-type='T052'>
            <OverflowText text={place}>{place}</OverflowText>
          </p>
        )}
      </div>
      <div className={styles.focusFooter}>
        <span className={styles.muted} data-type='T052'>
          {totalReports ? plural(totalReports, 'direct report') : 'No direct reports'}
        </span>
        <Button size='sm' iconRight='I032' href={links.profileHref(person.memberId)}>
          View profile
        </Button>
      </div>
    </article>
  )
}

/** The next node an arrow key lands on: up the chain, down to the reports, or across them. */
function arrowTarget(tree: HTMLElement, from: HTMLElement, key: string): HTMLElement | null {
  const level = from.dataset.chartNode as NodeLevel | undefined
  const index = Number(from.dataset.index ?? 0)
  const node = (selector: string) => tree.querySelector<HTMLElement>(`[data-chart-node]${selector}`)
  if (key === 'ArrowUp')
    return level === 'report'
      ? node('[data-chart-node="focus"]')
      : level === 'focus'
        ? node('[data-chart-node="manager"]')
        : null
  if (key === 'ArrowDown')
    return level === 'manager'
      ? node('[data-chart-node="focus"]')
      : level === 'focus'
        ? node('[data-chart-node="report"]')
        : null
  if (level !== 'report' || (key !== 'ArrowLeft' && key !== 'ArrowRight')) return null
  return node(`[data-chart-node="report"][data-index="${index + (key === 'ArrowLeft' ? -1 : 1)}"]`)
}

interface OrgChartProps {
  branch: ChartBranch
  /** Reports per page: four on a wide screen, one on a phone. */
  pageSize: number
  links: PersonLinks
  onFocus: (memberId: string) => void
  onPageChange: (page: number) => void
  /** The viewer just moved here from a state without a chart, so its subject takes focus. */
  focusOnMount: boolean
}

/**
 * One branch of the organization: the manager above the person in focus, and a page of their
 * reports below, joined by reporting lines. Moving the focus replaces the branch, so the chart
 * always fits its column and never needs panning or zoom; the arrow keys walk it like a tree.
 */
export function OrgChart({
  branch,
  pageSize,
  links,
  onFocus,
  onPageChange,
  focusOnMount,
}: OrgChartProps) {
  const { person, chain, reports, totalReports, page } = branch
  const [manager] = chain
  const tree = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const pager = useRef<HTMLDivElement>(null)
  const restoreTo = useRef<'heading' | 'pager'>('heading')
  const shown = `${person.memberId}/${page}`
  const settled = useRef<string | null>(null)

  // A new branch replaces the node that was chosen to reach it, so focus that was in the chart lands
  // on the new subject; paging keeps it on the pager, on the other button if the pressed one is now
  // disabled. Focus elsewhere, such as in search, stays where it is.
  useLayoutEffect(() => {
    if (settled.current === shown) return
    const mounting = settled.current === null
    settled.current = shown
    if (mounting && !focusOnMount) return
    const target = restoreTo.current
    restoreTo.current = 'heading'
    const active = document.activeElement
    if (active && active !== document.body && !tree.current?.contains(active)) return
    if (target === 'heading') {
      heading.current?.focus()
      return
    }
    if (active instanceof HTMLButtonElement && !active.disabled && pager.current?.contains(active))
      return
    pager.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [shown, focusOnMount])

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!tree.current || !(event.target instanceof HTMLElement)) return
    if (!event.target.dataset.chartNode || event.altKey || event.metaKey || event.ctrlKey) return
    const next = arrowTarget(tree.current, event.target, event.key)
    if (!next) return
    event.preventDefault()
    next.focus()
  }

  const pageCount = Math.ceil(totalReports / pageSize)
  return (
    <section ref={tree} className={styles.tree} aria-label='Org chart' onKeyDown={onKeyDown}>
      <div className={styles.branch}>
        {manager && (
          <div className={styles.manager} data-lineage={chain.length > 1 || undefined}>
            <ChartNode person={manager} level='manager' index={0} links={links} onFocus={onFocus} />
          </div>
        )}
        <div
          className={styles.subject}
          data-manager={manager ? '' : undefined}
          data-reports={reports.length ? '' : undefined}
        >
          <FocusCard
            person={person}
            totalReports={totalReports}
            links={links}
            headingRef={heading}
          />
        </div>
        {reports.length > 0 && (
          <ol className={styles.reports} aria-label={`Direct reports of ${person.name}`}>
            {reports.map((report, index) => (
              <li key={report.memberId} className={styles.report}>
                <ChartNode
                  person={report}
                  level='report'
                  index={index}
                  links={links}
                  onFocus={onFocus}
                  department={report.department}
                  reportCount={report.reportCount}
                />
              </li>
            ))}
          </ol>
        )}
        {pageCount > 1 && (
          <div ref={pager} className={styles.pager}>
            <Pagination
              label={`Direct reports of ${person.name}`}
              page={page}
              pageCount={pageCount}
              onPageChange={(next) => {
                restoreTo.current = 'pager'
                onPageChange(next)
              }}
            />
          </div>
        )}
      </div>
    </section>
  )
}
