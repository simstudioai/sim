import { queryOptions, useQuery } from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import { getPeopleGraphContract, getPersonContract } from '@/lib/api/contracts/people'

const PEOPLE_STALE_TIME = 60 * 1000
const VISIBLE_PROFILE_REFRESH_MS = 5 * 60_000

const peopleKeys = {
  all: ['people'] as const,
  organization: (organizationId: string) => [...peopleKeys.all, organizationId] as const,
  person: (organizationId: string, memberId: string) =>
    [...peopleKeys.organization(organizationId), 'person', memberId] as const,
  graph: (organizationId: string) => [...peopleKeys.organization(organizationId), 'graph'] as const,
}

/** The whole organization's graph is large, so it refreshes only when it goes stale and is read again. */
const PEOPLE_GRAPH_STALE_TIME = 5 * 60_000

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

/** Everyone in the organization's reporting structure, and where the viewer sits in it. */
export function peopleGraphQueryOptions(organizationId: string) {
  return queryOptions({
    queryKey: peopleKeys.graph(organizationId),
    queryFn: ({ signal }) =>
      requestJson(getPeopleGraphContract, { params: { id: organizationId }, signal }),
    staleTime: PEOPLE_GRAPH_STALE_TIME,
  })
}

export function usePeopleGraph(organizationId: string) {
  return useQuery({
    ...peopleGraphQueryOptions(organizationId),
    retry: (failures, error) => !(isApiClientError(error) && error.status === 403) && failures < 1,
  })
}
