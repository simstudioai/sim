import { useRef } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isRefusedReadError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  getPeopleGraphContract,
  getPersonContract,
  importPeopleContract,
  listPeopleContract,
  type PeopleImportBody,
  type PersonBody,
  updatePersonContract,
} from '@/lib/api/contracts/people'

const PEOPLE_STALE_TIME = 60 * 1000
/** The whole chart is the heaviest read and changes rarely; edits invalidate it. */
const PEOPLE_GRAPH_STALE_TIME = 5 * 60 * 1000
const VISIBLE_PROFILE_REFRESH_MS = 5 * 60_000

export const peopleKeys = {
  all: ['people'] as const,
  organization: (organizationId: string) => [...peopleKeys.all, organizationId] as const,
  list: (organizationId: string, search: string, scope?: 'members') =>
    [...peopleKeys.organization(organizationId), 'list', scope, search] as const,
  graph: (organizationId: string) => [...peopleKeys.organization(organizationId), 'graph'] as const,
  person: (organizationId: string, memberId: string) =>
    [...peopleKeys.organization(organizationId), 'person', memberId] as const,
}

/** People matching a search, paged; `members` leaves out directory entries with no account. */
export function usePeople(
  organizationId: string,
  search: string,
  options: { scope?: 'members'; enabled?: boolean } = {}
) {
  return useInfiniteQuery({
    queryKey: peopleKeys.list(organizationId, search, options.scope),
    enabled: options.enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      requestJson(listPeopleContract, {
        params: { id: organizationId },
        query: { scope: options.scope, search: search || undefined, cursor: pageParam },
        signal,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: PEOPLE_STALE_TIME,
    placeholderData: (previous, query) =>
      query?.queryKey[1] === organizationId && query.queryKey[3] === options.scope
        ? previous
        : undefined,
  })
}

/** Retries a failed read once, never one the server refused: retrying can't change the answer. */
function retryUnlessRefused(failures: number, error: unknown) {
  return !isRefusedReadError(error) && failures < 1
}

/** The whole organization's reporting structure, for the People chart. */
export function usePeopleGraph(organizationId: string) {
  return useQuery({
    queryKey: peopleKeys.graph(organizationId),
    queryFn: ({ signal }) =>
      requestJson(getPeopleGraphContract, { params: { id: organizationId }, signal }),
    retry: retryUnlessRefused,
    staleTime: PEOPLE_GRAPH_STALE_TIME,
  })
}

export function usePerson(organizationId: string, memberId: string) {
  return useQuery({
    queryKey: peopleKeys.person(organizationId, memberId),
    queryFn: ({ signal }) =>
      requestJson(getPersonContract, { params: { id: organizationId, memberId }, signal }),
    refetchInterval: VISIBLE_PROFILE_REFRESH_MS,
    retry: retryUnlessRefused,
    staleTime: PEOPLE_STALE_TIME,
  })
}

/** A profile change can move anyone's manager, reports, or department, so it refreshes them all. */
function useInvalidatePeople(organizationId: string) {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: peopleKeys.organization(organizationId) })
}

export function useUpdatePerson(organizationId: string) {
  const invalidate = useInvalidatePeople(organizationId)
  return useMutation({
    mutationFn: ({ memberId, body }: { memberId: string; body: PersonBody }) =>
      requestJson(updatePersonContract, { params: { id: organizationId, memberId }, body }),
    onSuccess: invalidate,
  })
}

export function useImportPeople(organizationId: string) {
  const invalidate = useInvalidatePeople(organizationId)
  // Provider tokens must never enter the mutation cache or its devtools.
  const nextRequest = useRef<PeopleImportBody | null>(null)
  const mutation = useMutation({
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    mutationFn: () => {
      const body = nextRequest.current
      nextRequest.current = null
      if (!body) throw new Error('Select import source')
      return requestJson(importPeopleContract, { params: { id: organizationId }, body })
    },
    onSuccess: (result) => {
      if (result.applied) return invalidate()
    },
  })
  return {
    submit: (body: PeopleImportBody) => {
      nextRequest.current = body
      return mutation.mutateAsync()
    },
    isPending: mutation.isPending,
  }
}
