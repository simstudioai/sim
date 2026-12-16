'use client'

import { useState } from 'react'
import { Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { Button } from '@sim/emcn/button'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import {
  DirectoryHeading,
  DirectoryPage,
} from '@/app/(product)/_components/resource-directory/resource-directory'
import {
  useChartRoots,
  useOrgChart,
  usePeoplePath,
  usePeoplePicker,
  usePeopleViewer,
} from '@/app/(product)/_lib/data/people'
import { personHref } from '@/app/(product)/_lib/shared/people'
import { isRefusal } from '@/app/(product)/_lib/shared/query-view'
import {
  NoReportingLines,
  OutsideChart,
  PersonUnavailable,
} from '@/app/(product)/o/[organizationId]/people/_components/chart-empty/chart-empty'
import { OrgChart } from '@/app/(product)/o/[organizationId]/people/_components/org-chart/org-chart'
import { PeopleSearch } from '@/app/(product)/o/[organizationId]/people/_components/people-search/people-search'

function chartHref(peoplePath: string, memberId: string): string {
  return `${peoplePath}?${new URLSearchParams({ view: 'chart', focus: memberId })}`
}

interface PeoplePageProps {
  organizationId: string
}

/**
 * People: the organization's chart, centered on the viewer until they move it. Search finds anyone
 * by name, title or department; the reporting path, the top-level teams and My position move the
 * chart's focus, and every move is a history entry so Back retraces it.
 */
export function PeoplePage({ organizationId }: PeoplePageProps) {
  const peoplePath = usePeoplePath()
  const viewer = usePeopleViewer()
  const chart = useOrgChart(organizationId)
  const finder = usePeoplePicker(organizationId)
  const teams = usePeoplePicker(organizationId, 'roots')

  const refused = isRefusal(chart.error)
  const [shown, setShown] = useState(chart.branch)
  if (chart.branch && chart.branch !== shown) setShown(chart.branch)
  if (refused && shown) setShown(undefined)
  const branch = refused ? undefined : (chart.branch ?? shown)

  const outside = Boolean(branch && !branch.chain.length && !branch.totalReports)
  const roots = useChartRoots(organizationId, outside)
  const { firstTeam } = roots

  const [moved, setMoved] = useState(false)
  const term = finder.search.query.trim()
  const [results, setResults] = useState(finder.people)
  if (!finder.search.loading && finder.people !== results) setResults(finder.people)

  function search(query: string) {
    finder.onOpenChange(Boolean(query.trim()))
    finder.search.onQueryChange(query)
  }

  function moveTo(focus: string | null) {
    search('')
    setMoved(true)
    void chart.setView({ view: 'chart', focus, page: null }, { history: 'push' })
  }

  const links = {
    profileHref: (memberId: string) => personHref(peoplePath, memberId, chart.profileQuery),
    chartUrl: (memberId: string) =>
      new URL(chartHref(peoplePath, memberId), window.location.origin).href,
  }

  const teamActions = (): MenuAction[] => {
    if (teams.people.length)
      return teams.people.map((person) => ({
        id: person.memberId,
        label: person.name,
        onSelect: () => moveTo(person.memberId),
      }))
    if (teams.search.loading || teams.search.error) return []
    return [{ id: 'none', label: teams.search.emptyMessage, disabled: true }]
  }

  const emptyOrganization = outside && roots.emptyOrganization
  const navigable = Boolean(branch || chart.error) && !(outside && !roots.settled)
  const atMyPosition = !chart.focus && chart.page === 1

  return (
    <DirectoryPage>
      <DirectoryHeading
        title='People'
        description='Find anyone and see how your organization fits together.'
      />
      <ControlBar
        search={
          <SearchField
            variant='quiet'
            label='Search people'
            placeholder='Search people…'
            value={finder.search.query}
            onValueChange={search}
          />
        }
        trail={
          branch &&
          !outside &&
          !term &&
          !chart.compact && (
            <Breadcrumbs
              label='Reporting path'
              items={[
                ...[...branch.chain].reverse().map((manager) => ({
                  id: manager.memberId,
                  label: manager.name,
                  href: chartHref(peoplePath, manager.memberId),
                })),
                { id: branch.person.memberId, label: branch.person.name },
              ]}
            />
          )
        }
      >
        {navigable && !emptyOrganization && (
          <>
            <Menu
              label='Top-level teams'
              triggerText='Teams'
              triggerSize='default'
              heading='Top-level teams'
              align='end'
              onOpenChange={teams.onOpenChange}
              search={{
                label: 'Search teams',
                value: teams.search.query,
                onValueChange: teams.search.onQueryChange,
              }}
              actions={teamActions}
            />
            <Button
              disabled={atMyPosition && !term}
              disabledReason='The chart is on your position'
              onClick={() => moveTo(null)}
            >
              My position
            </Button>
          </>
        )}
      </ControlBar>
      {teams.search.error && (
        <FailureNotice
          message='Top-level teams could not be loaded.'
          onRetry={teams.search.onRetry}
        />
      )}
      {term ? (
        finder.search.error && !results.length ? (
          <FailureNotice message='People could not be searched.' onRetry={finder.search.onRetry} />
        ) : (
          (results.length > 0 || !finder.search.loading) && (
            <PeopleSearch
              people={results}
              loadMore={{
                hasMore: finder.search.hasMore,
                loading: finder.search.loading,
                error: finder.search.error,
                onLoadMore: finder.search.onLoadMore,
                onRetry: finder.search.onRetry,
              }}
              profileHref={links.profileHref}
              onView={moveTo}
            />
          )
        )
      ) : refused ? (
        <PersonUnavailable onMyPosition={chart.focus ? () => moveTo(null) : undefined} />
      ) : !branch ? (
        chart.error && (
          <FailureNotice message='The org chart could not be loaded.' onRetry={chart.retry} />
        )
      ) : !outside ? (
        <OrgChart
          branch={branch}
          pageCount={chart.pageCount}
          links={links}
          onFocus={moveTo}
          onPageChange={(page) => void chart.setView({ page })}
          focusOnMount={moved}
        />
      ) : !roots.settled ? null : emptyOrganization ? (
        <NoReportingLines
          provisioningHref={
            viewer.isAdmin && viewer.canOpenProvisioningSettings
              ? viewer.provisioningSettingsHref
              : undefined
          }
        />
      ) : (
        <OutsideChart
          name={chart.focus ? branch.person.name : undefined}
          profileHref={links.profileHref(branch.person.memberId)}
          onExplore={firstTeam ? () => moveTo(firstTeam.memberId) : undefined}
        />
      )}
    </DirectoryPage>
  )
}
