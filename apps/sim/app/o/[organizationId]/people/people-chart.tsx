'use client'

import {
  Fragment,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
} from 'react'
import {
  Button,
  Chip,
  ChipCombobox,
  cn,
  focusRingOutsetClass,
  scrollFadeAttributes,
  scrollFadeXClass,
  useScrollEdges,
} from '@sim/emcn'
import { ChevronLeft, ChevronRight, Search } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import { EmptyState } from '@/components/empty-state/empty-state'
import { QueryLoadError } from '@/components/resource-states'
import type { SettingsAction } from '@/components/settings/settings-header'
import { LoadingStatus } from '@/components/ui'
import { isApiClientError, readableData } from '@/lib/api/client/errors'
import { CHART_REPORTS_PAGE_SIZE } from '@/lib/api/contracts/people'
import { ChartCanvas } from '@/app/o/[organizationId]/people/chart-canvas'
import { ChartEmptyState } from '@/app/o/[organizationId]/people/chart-empty-state'
import {
  peopleParsers,
  peopleUrlKeys,
  serializePeopleView,
} from '@/app/o/[organizationId]/people/search-params'
import { usePeoplePicker } from '@/app/o/[organizationId]/people/use-people-picker'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { usePeople, usePeopleChart } from '@/hooks/queries/people'
import { useIsMobile } from '@/hooks/use-is-mobile'

interface PeopleChartProps {
  organizationId: string
  /** The page's actions (Sync directory, Import), at the end of the control bar. */
  actions?: SettingsAction[]
}

interface FindPersonProps {
  rootsLabel?: string
  organizationId: string
  onSelect: (id: string) => void
}

function FindPerson({ organizationId, onSelect, rootsLabel }: FindPersonProps) {
  const { search, pickerProps } = usePeoplePicker(organizationId, rootsLabel ? 'roots' : undefined)
  return (
    <ChipCombobox
      aria-label={rootsLabel ? 'Browse top-level teams' : 'Find a person'}
      {...pickerProps}
      overlayContent={
        rootsLabel ?? (
          <span className='flex items-center gap-2'>
            <Search className='size-3.5' />
            Find a person
          </span>
        )
      }
      overlayLabel={rootsLabel ?? 'Find a person'}
      placeholder={rootsLabel ?? 'Find a person'}
      searchPlaceholder={rootsLabel ? 'Search team leads…' : 'Search name, title or email…'}
      className={rootsLabel ? 'max-w-48' : 'w-44 max-w-full'}
      dropdownWidth={300}
      align='start'
      onChange={onSelect}
      emptyMessage={
        rootsLabel && !search ? 'No teams with reporting lines yet' : 'No matching people'
      }
    />
  )
}

interface ReportingPathProps {
  children: ReactNode
}

function ReportingPath({ children }: ReportingPathProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(scrollRef, { axis: 'x' })
  return (
    <nav aria-label='Reporting path' className='shrink-0'>
      <div
        ref={scrollRef}
        className={cn('overflow-x-auto px-4 pb-2 text-sm md:px-page-inline', scrollFadeXClass)}
        {...scrollFadeAttributes(edges)}
      >
        <div className='flex w-max min-w-full items-center gap-1'>{children}</div>
      </div>
    </nav>
  )
}

export function PeopleChart({ organizationId, actions }: PeopleChartProps) {
  const { organization } = useOrganizationContext()
  const [origin, setView] = useQueryStates(peopleParsers, peopleUrlKeys)
  const { focus, page } = origin
  const size = CHART_REPORTS_PAGE_SIZE
  const columns = useIsMobile() ? 1 : 4
  const chart = usePeopleChart(organizationId, focus, Math.max(1, Math.min(page, 1_000_000)))
  const notFound = isApiClientError(chart.error) && chart.error.status === 404
  // A transient refresh failure keeps the chart on screen; a refusal replaces it.
  const branch = readableData(chart)
  const profileQuery = serializePeopleView({
    ...origin,
    view: 'chart',
    focus: branch?.person.memberId ?? focus,
    page: branch?.page ?? page,
    panel: null,
  })
  const currentPerson = useRef<HTMLElement | null>(null)
  const previousReports = useRef<HTMLButtonElement>(null)
  const nextReports = useRef<HTMLButtonElement>(null)
  const pendingFocus = useRef<{
    focus: string
    page: number
    trigger: HTMLElement
    target: 'person' | 'previous' | 'next'
  } | null>(null)
  const focusPerson = useCallback(
    (id: string, event?: MouseEvent<HTMLButtonElement>) => {
      pendingFocus.current =
        event?.detail === 0
          ? { focus: id, page: 1, trigger: event.currentTarget, target: 'person' }
          : null
      void setView({ focus: id, page: 1, view: 'chart' }, { history: 'push' })
    },
    [setView]
  )
  const changePage = (
    value: number,
    target: 'previous' | 'next',
    event: MouseEvent<HTMLButtonElement>
  ) => {
    pendingFocus.current =
      event.detail === 0 ? { focus, page: value, trigger: event.currentTarget, target } : null
    void setView({ page: value })
  }
  useLayoutEffect(() => {
    const pending = pendingFocus.current
    if (!branch || !pending || pending.focus !== focus || pending.page !== page) return
    pendingFocus.current = null
    if (document.activeElement !== document.body && document.activeElement !== pending.trigger)
      return
    const controls =
      pending.target === 'next'
        ? [nextReports.current, previousReports.current]
        : [previousReports.current, nextReports.current]
    const target =
      pending.target === 'person'
        ? currentPerson.current
        : (controls.find((button) => button && !button.disabled) ?? currentPerson.current)
    target?.focus()
  }, [branch, focus, page])
  const setCurrentPerson = useCallback((element: HTMLElement | null) => {
    currentPerson.current = element
  }, [])
  const unconnected = branch && !branch.chain.length && !branch.totalReports
  /** Teams to browse from an unconnected position; with none, the picker would only ever be empty. */
  const roots = usePeople(organizationId, '', '', { scope: 'roots', enabled: Boolean(unconnected) })
  const hasTeams = Boolean(roots.data?.pages[0]?.people.length)
  return (
    <>
      <Resource.Options
        aside={
          <>
            {unconnected && hasTeams && (
              <div className='min-w-0'>
                <FindPerson
                  organizationId={organizationId}
                  rootsLabel={organization.name}
                  onSelect={focusPerson}
                />
              </div>
            )}
            <div className='min-w-0'>
              <FindPerson organizationId={organizationId} onSelect={focusPerson} />
            </div>
          </>
        }
        actions={actions}
      />
      {chart.error && !notFound && (
        <QueryLoadError query={chart} fallback="Couldn't load the org chart" />
      )}
      {branch && unconnected ? (
        <div className='flex min-h-0 flex-1 flex-col overflow-y-auto'>
          <ChartEmptyState
            organizationId={organizationId}
            person={branch.person}
            profileQuery={profileQuery}
            currentPersonRef={setCurrentPerson}
          />
        </div>
      ) : branch ? (
        <>
          <ReportingPath>
            <div className='shrink-0'>
              <FindPerson
                organizationId={organizationId}
                rootsLabel={organization.name}
                onSelect={focusPerson}
              />
            </div>
            {branch.chain
              .slice()
              .reverse()
              .map((manager) => (
                <Fragment key={manager.memberId}>
                  <ChevronRight aria-hidden className='size-3.5 shrink-0 text-[var(--text-icon)]' />
                  <Chip onClick={(event) => focusPerson(manager.memberId, event)}>
                    {manager.name}
                  </Chip>
                </Fragment>
              ))}
            <ChevronRight aria-hidden className='size-3.5 shrink-0 text-[var(--text-icon)]' />
            <h2
              ref={setCurrentPerson}
              tabIndex={-1}
              aria-current='page'
              className={cn('shrink-0 rounded-md text-[var(--text-primary)]', focusRingOutsetClass)}
            >
              {branch.person.name}
            </h2>
          </ReportingPath>
          <ChartCanvas
            key={`${branch.person.memberId}/${branch.page}/${columns}`}
            organizationId={organizationId}
            branch={branch}
            columns={columns}
            profileQuery={profileQuery}
            onFocus={focusPerson}
          />
          <div
            // The chart's frame shows the count for a single page of reports; this still announces it.
            className={
              branch.totalReports > 0 && branch.totalReports <= size
                ? 'sr-only'
                : 'flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm text-[var(--text-muted)] md:px-page-inline'
            }
            aria-live='polite'
          >
            <span>
              {branch.totalReports
                ? `${branch.totalReports} direct report${branch.totalReports === 1 ? '' : 's'}`
                : 'No direct reports'}
            </span>
            {branch.totalReports > size && (
              <div className='flex items-center gap-2'>
                <span className='tabular-nums'>
                  {`${(branch.page - 1) * size + 1}–${(branch.page - 1) * size + branch.reports.length}`}{' '}
                  of {branch.totalReports}
                </span>
                <Button
                  ref={previousReports}
                  aria-label='Previous reports'
                  variant='ghost'
                  size='icon-sm'
                  className='pointer-coarse:size-11'
                  disabled={branch.page === 1}
                  onClick={(event) => changePage(branch.page - 1, 'previous', event)}
                >
                  <ChevronLeft />
                </Button>
                <Button
                  ref={nextReports}
                  aria-label='Next reports'
                  variant='ghost'
                  size='icon-sm'
                  className='pointer-coarse:size-11'
                  disabled={branch.page * size >= branch.totalReports}
                  onClick={(event) => changePage(branch.page + 1, 'next', event)}
                >
                  <ChevronRight />
                </Button>
              </div>
            )}
          </div>
        </>
      ) : chart.error ? (
        notFound && (
          <EmptyState
            inset='page'
            title='Person unavailable'
            action={
              <Chip onClick={() => void setView({ focus: '', page: 1, view: 'directory' })}>
                Open directory
              </Chip>
            }
          />
        )
      ) : (
        <LoadingStatus>Loading org chart…</LoadingStatus>
      )}
    </>
  )
}
