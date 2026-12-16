import { infiniteQueryOptions, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  getPeopleChartContract,
  getPersonContract,
  listPeopleContract,
} from '@/lib/api/contracts/people'

const PEOPLE_STALE_TIME = 60 * 1000
const VISIBLE_PROFILE_REFRESH_MS = 5 * 60_000

const peopleKeys = {
  all: ['people'] as const,
  organization: (organizationId: string) => [...peopleKeys.all, organizationId] as const,
  list: (
    organizationId: string,
    search: string,
    department: string,
    scope?: 'roots' | 'members',
    departmentKey?: string
  ) =>
    [
      ...peopleKeys.organization(organizationId),
      'list',
      scope,
      search,
      department,
      departmentKey,
    ] as const,
  chart: (organizationId: string, memberId: string, page: number, size: number) =>
    [...peopleKeys.organization(organizationId), 'chart', memberId, page, size] as const,
  person: (organizationId: string, memberId: string) =>
    [...peopleKeys.organization(organizationId), 'person', memberId] as const,
}

interface PeopleListOptions {
  scope?: 'roots' | 'members'
  departmentKey?: string
}

export function peopleListQueryOptions(
  organizationId: string,
  search: string,
  department: string,
  options: PeopleListOptions = {}
) {
  return infiniteQueryOptions({
    queryKey: peopleKeys.list(
      organizationId,
      search,
      department,
      options.scope,
      options.departmentKey
    ),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      requestJson(listPeopleContract, {
        params: { id: organizationId },
        query: {
          scope: options.scope,
          search: search || undefined,
          department: options.departmentKey ? undefined : department || undefined,
          departmentKey: options.departmentKey || undefined,
          cursor: pageParam,
        },
        signal,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: PEOPLE_STALE_TIME,
  })
}

export function usePeople(
  organizationId: string,
  search: string,
  department: string,
  { enabled, ...options }: PeopleListOptions & { enabled?: boolean } = {}
) {
  return useInfiniteQuery({
    ...peopleListQueryOptions(organizationId, search, department, options),
    enabled,
    placeholderData: (previous, query) =>
      query?.queryKey[1] === organizationId && query.queryKey[3] === options.scope
        ? previous
        : undefined,
  })
}

/** A page of `size` reports around the person in focus; a page past the end reads the last. */
export function usePeopleChart(
  organizationId: string,
  memberId: string,
  page: number,
  size: number
) {
  return useQuery({
    queryKey: peopleKeys.chart(organizationId, memberId, page, size),
    queryFn: ({ signal }) =>
      requestJson(getPeopleChartContract, {
        params: { id: organizationId },
        query: { memberId: memberId || undefined, page, size },
        signal,
      }),
    refetchInterval: VISIBLE_PROFILE_REFRESH_MS,
    retry: (failures, error) => !(isApiClientError(error) && error.status === 404) && failures < 1,
    staleTime: PEOPLE_STALE_TIME,
  })
}

export function usePerson(organizationId: string, memberId: string) {
  return useQuery({
    queryKey: peopleKeys.person(organizationId, memberId),
    queryFn: ({ signal }) =>
      requestJson(getPersonContract, { params: { id: organizationId, memberId }, signal }),
    refetchInterval: VISIBLE_PROFILE_REFRESH_MS,
    retry: (failures, error) => !(isApiClientError(error) && error.status === 404) && failures < 1,
    staleTime: PEOPLE_STALE_TIME,
  })
}
