import type { PermissionType } from '@sim/platform-authz/predicates'
import type { CursorKey, ListSortOrder } from '@/lib/api/list-query'
import type {
  AccessRequestApplyOutcome,
  AccessRequestDecision,
  AccessRequestFilingContext,
  WorkspaceBudgetChange,
  WorkspaceMembershipChange,
} from '@/ee/access-requests/lib/schemas'
import type {
  AccessRequestScope,
  AccessRequestTarget,
  StoredAccessRequestTarget,
} from '@/ee/access-requests/lib/targets'

export type AccessRequestStatus = 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'

export interface AccessRequestSettings {
  allowRequests: boolean
}

export interface AccessRequestRecord {
  id: string
  organizationId: string
  workspaceId: string | null
  target: StoredAccessRequestTarget
  targetLabel: string
  reason: string
  status: AccessRequestStatus
  decisionReason: string | null
  createdAt: string
  decidedAt: string | null
  groupName: string | null
  requester: { id: string; name: string | null; email: string }
  /** Who filed the request for the requester; null when the requester filed it. */
  filedBy: AccessRequestParty | null
  /**
   * Who decided the request; null while pending, when it ended on its own, or when it was decided
   * before deciders were recorded.
   */
  decidedBy: AccessRequestParty | null
  context: AccessRequestFilingContext | null
}

/**
 * A person or organization API key that filed or decided a request. `id` is null once the user or
 * key is deleted; `name` is as it was when they acted.
 */
export interface AccessRequestParty {
  kind: 'user' | 'organization_api_key'
  id: string | null
  name: string
}

export interface AccessRequestPaging {
  sortBy: 'createdAt' | 'targetLabel'
  sortOrder: ListSortOrder
  cursorKeys?: CursorKey[]
}

export interface AccessRequestList {
  requests: AccessRequestRecord[]
  nextCursorKeys?: CursorKey[] | null
  total: number
  hasMore: boolean
}

export interface CreateAccessRequestInput {
  scope: AccessRequestScope
  target: AccessRequestTarget
  reason?: string
  /** The member the request is for, when an organization owner, admin, or key files it. */
  requesterUserId?: string
  context?: AccessRequestFilingContext
}

export type DiscoverAccessRequestsInput = AccessRequestScope & {
  limit: number
  offset: number
  search?: string
  sortOrder?: ListSortOrder
  targetKind?: AccessRequestTarget['kind']
  targetKey?: string
  state?: 'allowed' | 'requestable' | 'unavailable'
  /** The member to discover for, when an organization owner, admin, or key asks. */
  forUserId?: string
}

export interface AccessRequestDiscovery {
  enabled: boolean
  organizationId: string | null
  entries: {
    target: AccessRequestTarget
    label: string
    state: 'allowed' | 'requestable' | 'unavailable'
    reason: string | null
    pendingRequestId: string | null
    /** Whether the pending request is another member's, which the subject cannot open. */
    pendingRequestByAnother: boolean
  }[]
  total: number
  hasMore: boolean
}

export type ResolveAccessRequestDecision =
  | {
      action: 'apply'
      expectedFingerprint: string
      newLimitCredits?: number
      /** For a workspace membership request: the permission to grant, at most the requested one. */
      permission?: PermissionType
      /** For a workspace budget request: the new monthly budget, above the current one. */
      newWorkspaceLimitCredits?: number
      /** For a permission request: give the requester a grant, or change the group. */
      outcome?: AccessRequestApplyOutcome
      /** For a `grant` outcome: when the requester's access through the grant ends, ISO 8601. */
      endsAt?: string
    }
  | { action: 'decline'; reason: string }

export type AccessRequestImpact = AccessRequestDecision['impact']

/** What a reviewer chose for a permission request, which its preview and fingerprint reflect. */
export interface AccessRequestOutcomeChoice {
  outcome: AccessRequestApplyOutcome
}

export type AccessRequestPreview = Omit<
  AccessRequestDecision,
  | 'resolutionKind'
  | 'group'
  | 'currentLimitCredits'
  | 'membership'
  | 'workspaceBudget'
  | 'outcome'
  | 'grant'
> & {
  request: AccessRequestRecord
  canApply: boolean
  unavailableReason: string | null
} & (
    | {
        resolutionKind: 'permission'
        group: AccessRequestDecision['group']
        currentLimitCredits: null
        outcome: AccessRequestApplyOutcome
        grant: AccessRequestDecision['grant']
        /** Where a `grant` outcome applies; null for `policy` and for a fulfilled request. */
        grantPlaces: { appliesEverywhere: boolean; workspaceIds: string[] } | null
        /**
         * What a `grant` outcome gives: the requested item and each prerequisite it needs, which
         * lifts that restriction for the requester too. Null for `policy` and for a fulfilled request.
         */
        grantItems: { key: string; label: string; includedForKey: string | null }[] | null
        /**
         * For a `grant` outcome: the requester can already use the item and its prerequisites at the
         * request's place, so approving fulfills the request without writing a grant.
         */
        alreadyAvailable: boolean
      }
    | {
        resolutionKind: 'usage_limit'
        group: null
        currentLimitCredits: number | null
      }
    | {
        resolutionKind: 'workspace_membership'
        group: null
        currentLimitCredits: null
        membership: WorkspaceMembershipChange
      }
    | {
        resolutionKind: 'workspace_usage_limit'
        group: null
        currentLimitCredits: null
        workspaceBudget: WorkspaceBudgetChange
      }
  )

/** The kinds a list can send a viewer to request, and what the catalog calls each. */
export const ACCESS_REQUEST_CATALOG_KINDS = {
  provider: 'model providers',
} as const

export type AccessRequestCatalogKind = keyof typeof ACCESS_REQUEST_CATALOG_KINDS
