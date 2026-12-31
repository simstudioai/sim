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
