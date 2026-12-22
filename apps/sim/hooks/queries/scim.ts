import { useQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import { getScimConnectionContract } from '@/lib/api/contracts/organization-scim'

const SCIM_CONNECTION_STALE_TIME = 30 * 1000

export const scimKeys = {
  all: ['scim'] as const,
  connections: () => [...scimKeys.all, 'connection'] as const,
  connection: (organizationId?: string) =>
    [...scimKeys.connections(), organizationId ?? ''] as const,
  mappingLists: () => [...scimKeys.all, 'mappings'] as const,
  mappings: (organizationId?: string) =>
    [...scimKeys.mappingLists(), organizationId ?? ''] as const,
  activities: () => [...scimKeys.all, 'activity'] as const,
  activity: (organizationId?: string) => [...scimKeys.activities(), organizationId ?? ''] as const,
}

export function useScimConnection(organizationId?: string, enabled = true) {
  return useQuery({
    queryKey: scimKeys.connection(organizationId),
    queryFn: ({ signal }) =>
      requestJson(getScimConnectionContract, { params: { id: organizationId as string }, signal }),
    enabled: Boolean(organizationId) && enabled,
    staleTime: SCIM_CONNECTION_STALE_TIME,
  })
}
