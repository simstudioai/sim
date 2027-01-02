'use client'

import { useMemo, useState } from 'react'
import { PositionedMenu } from '@sim/emcn'
import { PlayOutline, ShieldCheck } from '@sim/emcn/icons'
import { formatCount } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { QueryLoadError, ResourceNoResults } from '@/components/resource-states'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import type { WorkflowTestRecord } from '@/lib/api/contracts/workflow-tests'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { ownerCell } from '@/app/workspace/[workspaceId]/components/resource/components/owner-cell'
import type {
  SearchConfig,
  SortConfig,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { timeCell } from '@/app/workspace/[workspaceId]/components/resource/components/time-cell'
import {
  Resource,
  type ResourceRow,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { resourceListState } from '@/app/workspace/[workspaceId]/components/resource/resource-list-state'
import {
  copyIdAction,
  copyRecordId,
  openInNewTabAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { TEST_COLUMNS, TESTS_SEARCH_PLACEHOLDER } from '@/app/workspace/[workspaceId]/tests/columns'
import { TestStatusText } from '@/app/workspace/[workspaceId]/tests/components/test-status-text'
import {
  testsParsers,
  testsSortParams,
  testsUrlKeys,
} from '@/app/workspace/[workspaceId]/tests/search-params'
import { useRunWorkflowTests, useWorkflowTests } from '@/hooks/queries/workflow-tests'
import { useWorkspaceMembersQuery } from '@/hooks/queries/workspace'
import { useContextMenu } from '@/hooks/use-context-menu'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useUrlSort } from '@/hooks/use-url-sort'

const SORT_OPTIONS = [
  { id: 'name', label: 'Name' },
  { id: 'cases', label: 'Cases' },
  { id: 'lastRun', label: 'Last run' },
  { id: 'updated', label: 'Last updated' },
]

function lastRunAt(test: WorkflowTestRecord): string | null {
  const latest = test.recentRuns[0]
  return latest ? (latest.completedAt ?? latest.startedAt) : null
}

const SORT_KEYS: Record<
  (typeof SORT_OPTIONS)[number]['id'],
  (test: WorkflowTestRecord) => string | number
> = {
  name: (test) => test.title.toLowerCase(),
  cases: (test) => test.caseCount,
  lastRun: (test) => lastRunAt(test) ?? '',
  updated: (test) => test.updatedAt,
}

interface TestsProps {
  workspaceId: string
}

export function Tests({ workspaceId }: TestsProps) {
  const router = useRouter()
  const { hasEditRole } = useUserPermissionsContext()
  const [{ search }, setFilters] = useQueryStates(testsParsers, testsUrlKeys)
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setFilters({ search: value }, options)
  )
  const debouncedSearch = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS)
  const { sort, dir, activeSort, onSort, onClear } = useUrlSort(testsSortParams, testsUrlKeys)
  const query = useWorkflowTests(workspaceId)
  const testsData = readableData(query)
  const { data: members } = useWorkspaceMembersQuery(workspaceId)
  const runTests = useRunWorkflowTests(workspaceId)
  const contextMenu = useContextMenu()
  const [menuTestName, setMenuTestName] = useState<string | null>(null)
  const testPath = (name: string) => `/workspace/${workspaceId}/tests/${name}`

  const membersById = useMemo(
    () => new Map((members ?? []).map((member) => [member.userId, member])),
    [members]
  )

  const tests = useMemo(() => {
    const term = debouncedSearch.trim().toLowerCase()
    const matching = (testsData ?? []).filter(
      (test) => !term || test.title.toLowerCase().includes(term) || test.name.includes(term)
    )
    const key = SORT_KEYS[sort]
    const direction = dir === 'asc' ? 1 : -1
    return [...matching].sort((a, b) => {
      const left = key(a)
      const right = key(b)
      return left < right ? -direction : left > right ? direction : 0
    })
  }, [testsData, debouncedSearch, sort, dir])

  const rows: ResourceRow[] = useMemo(
    () =>
      tests.map((test) => ({
        id: test.name,
        cells: {
          name: { icon: <ShieldCheck className='size-3.5' />, label: test.title },
          status: { content: <TestStatusText status={test.status} /> },
          cases: { label: formatCount(test.caseCount) },
          owner: ownerCell(test.createdByUserId, membersById),
          lastRun: timeCell(lastRunAt(test)),
          updated: timeCell(test.updatedAt),
        },
      })),
    [tests, membersById]
  )

  const searchConfig: SearchConfig = {
    value: search,
    onChange: setSearch,
    placeholder: TESTS_SEARCH_PLACEHOLDER,
  }
  const sortConfig: SortConfig = { options: SORT_OPTIONS, active: activeSort, onSort, onClear }
  const menuTest = testsData?.find((test) => test.name === menuTestName)
  const running = runTests.isPending || (testsData ?? []).some((test) => test.status === 'running')

  const listState = resourceListState({
    rowCount: rows.length,
    isLoading: query.isLoading,
    isPlaceholderData: query.isPlaceholderData,
    error: query.error,
    search: debouncedSearch,
    filterCount: 0,
  })

  return (
    <Resource>
      <Resource.Header title='Tests' />
      <Resource.Options
        search={searchConfig}
        sort={sortConfig}
        actions={
          hasEditRole
            ? [
                {
                  id: 'run-all',
                  label: running ? 'Running…' : 'Run all',
                  icon: PlayOutline,
                  disabled: running || (testsData ?? []).length === 0,
                  disabledReason: running ? undefined : 'No tests to run',
                  onSelect: () =>
                    runTests.mutate(
                      { version: 'deployed' },
                      {
                        onError: (error) => toastError("Couldn't run tests", error),
                      }
                    ),
                },
              ]
            : undefined
        }
      />
      {query.error && <QueryLoadError query={query} fallback="Couldn't load tests" />}
      <Resource.Table
        columns={TEST_COLUMNS}
        rows={rows}
        onRowClick={(name) => router.push(testPath(name))}
        onRowContextMenu={(event, name) => {
          setMenuTestName(name)
          contextMenu.handleContextMenu(event)
        }}
        emptyState={
          listState === 'empty' ? (
            'No tests yet. Ask Sim to write one'
          ) : listState === 'no-results' ? (
            <ResourceNoResults
              noun='tests'
              search={debouncedSearch}
              filterCount={0}
              onClear={() => setSearch('')}
            />
          ) : undefined
        }
      />
      {menuTest && (
        <PositionedMenu
          open={contextMenu.isOpen}
          position={contextMenu.position}
          onClose={contextMenu.closeMenu}
          actions={() => {
            const menuTestRunning = runTests.isPending || menuTest.status === 'running'
            return [
              openInNewTabAction(() =>
                window.open(testPath(menuTest.name), '_blank', 'noopener,noreferrer')
              ),
              copyIdAction(() => copyRecordId(menuTest.name)),
              hasEditRole && {
                id: 'run',
                label: menuTestRunning ? 'Running…' : 'Run',
                icon: PlayOutline,
                disabled: menuTestRunning,
                onSelect: () =>
                  runTests.mutate(
                    { version: 'deployed', names: [menuTest.name] },
                    { onError: (error) => toastError("Couldn't run test", error) }
                  ),
              },
            ]
          }}
        />
      )}
    </Resource>
  )
}
