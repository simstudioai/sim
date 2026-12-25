import { describe, expect, it } from 'vitest'
import { scanFile } from './check-react-query-patterns'

function categories(source: string) {
  return scanFile('apps/sim/hooks/queries/example.ts', source).map(
    ({ category, line }) => `${category}@${line}`
  )
}

describe('unbounded-status-poll', () => {
  it('flags a poll that only stops once the data reports a terminal status', () => {
    const source = [
      'export function useJobs() {',
      '  return useQuery({',
      '    queryKey: jobKeys.all,',
      '    queryFn: ({ signal }) => fetchJobs(signal),',
      '    staleTime: JOBS_STALE_TIME,',
      '    refetchInterval: (query) =>',
      "      query.state.data?.some((job) => job.status === 'running') ? POLL_MS : false,",
      '  })',
      '}',
    ].join('\n')
    expect(categories(source)).toEqual(['unbounded-status-poll@6'])
  })

  it('flags an in-flight predicate passed to a wrapper hook', () => {
    const source = [
      'useDocuments(id, {',
      '  refetchInterval: (data) => {',
      '    if (hasProcessingDocuments(data?.documents ?? [])) return POLL_MS',
      '    return false',
      '  },',
      '})',
    ].join('\n')
    expect(categories(source)).toEqual(['unbounded-status-poll@2'])
  })

  it('accepts a poll whose in-flight condition also bounds the work by age', () => {
    const source = [
      'useJob(id, {',
      '  refetchInterval: ({ state }) =>',
      "    state.data?.status === 'running' && Date.now() - state.data.startedAt < MAX_MS",
      '      ? POLL_MS',
      '      : false,',
      '})',
    ].join('\n')
    expect(categories(source)).toEqual([])
  })

  it('does not treat a poll cap, an age check outside the in-flight condition, or a bare Date.now() as a bound', () => {
    const source = [
      'useBuilds(id, {',
      '  refetchInterval: (query) =>',
      "    query.state.data?.status === 'pending' && query.state.dataUpdateCount < MAX_POLLS",
      '      ? POLL_MS',
      '      : false,',
      '})',
      'useJob(id, {',
      '  refetchInterval: ({ state }) => {',
      '    if (Date.now() > deadline) return false',
      "    return state.data?.status === 'running' ? POLL_MS : false",
      '  },',
      '})',
      'useTask(id, {',
      '  refetchInterval: ({ state }) =>',
      "    state.data?.status === 'pending' && Date.now() > 0 ? POLL_MS : false,",
      '})',
    ].join('\n')
    expect(categories(source)).toEqual([
      'unbounded-status-poll@2',
      'unbounded-status-poll@8',
      'unbounded-status-poll@14',
    ])
  })

  it('ignores a false branch keyed on something other than in-flight work', () => {
    const source = [
      'useSync(id, {',
      '  refetchInterval: (query) => {',
      '    const sync = query.state.data?.sync',
      '    if (!sync) return false',
      "    return sync.state === 'syncing' ? ACTIVE_MS : IDLE_MS",
      '  },',
      '})',
    ].join('\n')
    expect(categories(source)).toEqual([])
  })

  it('accepts an annotation naming what settles the work, and a poll that never stops', () => {
    const source = [
      'useJob(id, {',
      '  // rq-lint-allow: the reaper fails jobs past JOB_STALE_MS',
      "  refetchInterval: ({ state }) => (state.data?.status === 'running' ? POLL_MS : false),",
      '})',
      'useTests(id, {',
      "  refetchInterval: ({ state }) => (state.data?.status === 'running' ? FAST_MS : IDLE_MS),",
      '})',
    ].join('\n')
    expect(categories(source)).toEqual([])
  })
})

describe('eager-refetch', () => {
  it('flags refetches that bypass staleTime unless annotated with a reason', () => {
    const source = [
      'const a = {',
      "  refetchOnMount: 'always',",
      "  refetchOnWindowFocus: 'always',",
      '  // rq-lint-allow: seeded partial entry',
      "  refetchOnMount: 'always',",
      '  // rq-lint-allow:',
      "  refetchOnWindowFocus: 'always',",
      '  refetchOnWindowFocus: true,',
      '  refetchOnMount: true,',
      '}',
    ].join('\n')
    expect(categories(source)).toEqual(['eager-refetch@2', 'eager-refetch@3', 'eager-refetch@7'])
  })
})

describe('query-hook-location', () => {
  const at = (file: string, source: string) =>
    scanFile(file, source).map(({ category, line }) => `${category}@${line}`)
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/home/components/tabs/tabs.tsx'

  it('flags every query and mutation hook imported outside the query layers', () => {
    const source = [
      "import { useQueryClient } from '@tanstack/react-query'",
      'import {',
      '  keepPreviousData,',
      '  useMutation,',
      '  useQueries as useAll,',
      "} from '@tanstack/react-query'",
      "import { useSuspenseQueries, useInfiniteQuery } from '@tanstack/react-query'",
    ].join('\n')
    expect(at(COMPONENT, source)).toEqual([
      'query-hook-location@2',
      'query-hook-location@2',
      'query-hook-location@7',
      'query-hook-location@7',
    ])
    expect(at('apps/sim/hooks/use-github-installation-setup.ts', source)).toHaveLength(4)
  })

  it('leaves the query layers, scripts, types, the client and helpers alone', () => {
    const hooks = "import { useMutation, useQuery } from '@tanstack/react-query'"
    expect(at('apps/sim/hooks/queries/tables.ts', hooks)).toEqual([])
    expect(at('apps/sim/ee/sso/hooks/sso.ts', hooks)).toEqual([])
    expect(at('apps/sim/scripts/fixtures/desktop-source-connect.tsx', hooks)).toEqual([])
    const source = [
      "import type { UseQueryResult } from '@tanstack/react-query'",
      "import type { useQuery } from '@tanstack/react-query'",
      "import { type UseMutationResult, skipToken, useQueryClient } from '@tanstack/react-query'",
    ].join('\n')
    expect(at(COMPONENT, source)).toEqual([])
  })
})

describe('loading-error-flag', () => {
  const at = (file: string, source: string) =>
    scanFile(file, source).map(({ category, line }) => `${category}@${line}`)

  it('flags isLoadingError read or destructured anywhere outside the client helpers', () => {
    const source = [
      'const { data, isLoadingError } = useTables(workspaceId)',
      'if (query.isLoadingError) return <QueryLoadError query={query} />',
    ].join('\n')
    expect(at('apps/sim/app/workspace/[workspaceId]/tables/tables.tsx', source)).toEqual([
      'loading-error-flag@1',
      'loading-error-flag@2',
    ])
    expect(at('apps/sim/hooks/queries/tables.ts', source)).toHaveLength(2)
  })

  it('leaves comments and the client helpers alone', () => {
    const source = [
      '// unlike isLoadingError, this also clears a refused refetch',
      ' * isLoadingError is false once data has loaded',
    ].join('\n')
    expect(at('apps/sim/app/x/page.tsx', source)).toEqual([])
    expect(at('apps/sim/lib/api/client/errors.ts', 'return query.isLoadingError')).toEqual([])
  })
})

describe('scan gate', () => {
  it('scans a file that only invalidates through the query client', () => {
    const source = [
      "import { useQueryClient } from '@tanstack/react-query'",
      "queryClient.invalidateQueries({ queryKey: ['organizations'] })",
    ].join('\n')
    expect(
      scanFile('apps/sim/app/_shell/providers/session-provider.tsx', source).map(
        ({ category, line }) => `${category}@${line}`
      )
    ).toEqual(['inline-query-key@2'])
  })
})

describe('workspace-query-fanout', () => {
  const fanouts = (source: string) =>
    scanFile('apps/sim/app/o/[organizationId]/home/composer.tsx', source)
      .filter(({ category }) => category === 'workspace-query-fanout')
      .map(({ line }) => line)

  it('flags useQueries mapped over a workspace list, however it is reached', () => {
    const source = [
      'useQueries({ queries: workspaces.map((ws) => getSkillsQueryOptions(ws.id)) })',
      'useSuspenseQueries({ queries: workspaceIds.map((id) => listOptions(id)) })',
      'useQueries({ queries: data.workspaces.map((ws) => listOptions(ws.id)) })',
      'rq.useQueries({ queries: (orgWorkspaces as Ws[]).filter(isActive).flatMap((ws) => both(ws)) })',
      'useQueries({ queries: (data?.workspaces ?? []).map((ws) => listOptions(ws.id)) })',
      'useQueries({ queries: workspaces?.map((ws) => listOptions(ws.id)) || [] })',
      'useQueries({ queries: enabled ? workspaces.map((ws) => listOptions(ws.id)) : [] })',
      'useQueries({ queries: (off ? [] : workspaceIds).map((id) => listOptions(id)) })',
      'useQueries({ queries: cachedQueries ?? workspaces.map((ws) => listOptions(ws.id)) })',
      'useQueries({ queries: (override ?? workspaces).map((ws) => listOptions(ws.id)) })',
    ].join('\n')
    expect(fanouts(source)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it('scans a file whose only parallel query is useSuspenseQueries', () => {
    expect(
      fanouts('useSuspenseQueries({ queries: workspaces.map((ws) => listOptions(ws.id)) })')
    ).toEqual([1])
  })

  it('leaves other lists, fixed query arrays and plain renders alone', () => {
    const source = [
      'useQueries({ queries: owners.map((owner) => getWorkflowListQueryOptions(owner)) })',
      'useQueries({ queries: selectedIds.map((id) => detailOptions(id)) })',
      'useQueries({ queries: [usersOptions(), workspacesOptions()] })',
      'const rows = workspaces.map((ws) => <Row key={ws.id} />)',
    ].join('\n')
    expect(fanouts(source)).toEqual([])
  })
})
