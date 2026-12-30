import type {
  AccessRequestApplyOutcome,
  AccessRequestGrantPlace,
} from '@/lib/access-requests/schemas'
import type {
  AccessRequestScope,
  AccessRequestStatus,
  DiscoverAccessRequestsQuery,
} from '@/lib/api/contracts/access-requests'

export const ACCESS_REQUESTS_STALE_TIME = 15_000

/** A discovery query without its offset, which the pages supply. */
export type DiscoveryPagesQuery = DiscoverAccessRequestsQuery extends infer Query
  ? Query extends unknown
    ? Omit<Query, 'offset'>
    : never
  : never

export const accessRequestKeys = {
  all: ['accessRequests'] as const,
  lists: () => [...accessRequestKeys.all, 'list'] as const,
  mine: (scope: AccessRequestScope, requestId: string) =>
    [...accessRequestKeys.lists(), 'mine', scope, requestId] as const,
  /** The viewer's requests a page at a time, for the settings list. */
  minePages: (scope: AccessRequestScope) =>
    [...accessRequestKeys.lists(), 'mine-pages', scope] as const,
  /** An organization's requests a page at a time, for the review list. */
  organizationPages: (
    organizationId: string,
    status: AccessRequestStatus | 'all',
    search: string
  ) =>
    [...accessRequestKeys.lists(), 'organization-pages', organizationId, status, search] as const,
  discoveries: () => [...accessRequestKeys.all, 'discovery'] as const,
  discovery: (query: DiscoverAccessRequestsQuery) =>
    [...accessRequestKeys.discoveries(), query] as const,
  /** The requestable catalog a page at a time; the query carries no offset. */
  discoveryPages: (query: DiscoveryPagesQuery) =>
    [...accessRequestKeys.discoveries(), 'pages', query] as const,
  details: () => [...accessRequestKeys.all, 'detail'] as const,
  organizationDetails: (organizationId: string) =>
    [...accessRequestKeys.details(), organizationId] as const,
  preview: (organizationId: string, requestId: string) =>
    [...accessRequestKeys.organizationDetails(organizationId), requestId] as const,
  previewFor: (
    organizationId: string,
    requestId: string,
    outcome: AccessRequestApplyOutcome,
    appliesIn?: AccessRequestGrantPlace
  ) => [...accessRequestKeys.preview(organizationId, requestId), outcome, appliesIn ?? ''] as const,
  settings: (organizationId: string) =>
    [...accessRequestKeys.all, 'settings', organizationId] as const,
}

export function workspaceFeatureDiscoveryQuery(workspaceId: string) {
  return {
    kind: 'workspace',
    workspaceId,
    targetKind: 'feature',
    limit: 100,
    offset: 0,
  } as const satisfies DiscoverAccessRequestsQuery
}

/** Every connector with its state, under one key for the picker and the controls that open it. */
export function knowledgeConnectorDiscoveryQuery(scope: AccessRequestScope) {
  return {
    ...scope,
    targetKind: 'knowledge_connector',
    limit: 100,
    offset: 0,
  } as const satisfies DiscoverAccessRequestsQuery
}
