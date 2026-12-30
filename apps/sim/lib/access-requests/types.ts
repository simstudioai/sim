import type { PermissionType } from '@sim/platform-authz/predicates'
import type { AccessGrantedFor, AccessRequestedFor } from '@/lib/access-requests/requested-for'
import type {
  AccessRequestApplyOutcome,
  AccessRequestDecision,
  AccessRequestFilingContext,
  AccessRequestGrantPlace,
  WorkspaceBudgetChange,
  WorkspaceMembershipChange,
} from '@/lib/access-requests/schemas'
import type {
  AccessRequestScope,
  AccessRequestTarget,
  StoredAccessRequestTarget,
} from '@/lib/access-requests/targets'
import type { CursorKey, ListSortOrder } from '@/lib/api/list-query'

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
  /** Who the requester asked for access for. */
  requestedFor: AccessRequestedFor
  /** Who approval gave it to; null until fulfilled, and for requests no permission answers. */
  grantedFor: AccessGrantedFor | null
  /**
   * Everyone whose request this entry holds, oldest first. Several people asking for one
   * workspace share an entry; a requester's own view of it names only them.
   */
  requesters: AccessRequestRequester[]
  /** Who filed the request for the requester; null when the requester filed it. */
  filedBy: AccessRequestParty | null
  /**
   * Who decided the request; null while pending, when it ended on its own, or when it was decided
   * before deciders were recorded.
   */
  decidedBy: AccessRequestParty | null
  context: AccessRequestFilingContext | null
}

/** One person asking, with their own reason: they each keep a request of their own. */
export interface AccessRequestRequester {
  requestId: string
  id: string
  name: string | null
  email: string
  reason: string
  createdAt: string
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
  /** Defaults to the workspace for an item only a workspace can use, and to the requester. */
  requestedFor?: AccessRequestedFor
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
  /** Has `state` also match an entry one of whose choices is in that state. */
  matchChoices?: boolean
  /** The member to discover for, when an organization owner, admin, or key asks. */
  forUserId?: string
}

/** One choice of whom to ask for, judged on its own. */
export interface AccessRequestChoice {
  requestedFor: AccessRequestedFor
  state: 'allowed' | 'requestable' | 'unavailable'
  reason: string | null
  /** The subject's own open request for this choice. */
  pendingRequestId: string | null
  /** The open entry someone else started for the workspace, which the subject can join. */
  openEntry: { requestedBy: string; createdAt: string } | null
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
    /** Whom the item can be requested for here; empty for a credit limit or budget. */
    choices: AccessRequestChoice[]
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
      /** For a permission request: give the requester or the workspace a grant, or change the group. */
      outcome?: AccessRequestApplyOutcome
      /** For a `grant` outcome: only the request's workspace, or every workspace. */
      appliesIn?: AccessRequestGrantPlace
      /** For either grant outcome: when the access ends, ISO 8601. */
      endsAt?: string
      /** What the approver tells the requesters, shown with the request. */
      note?: string
    }
  | { action: 'decline'; reason: string }

export type AccessRequestImpact = AccessRequestDecision['impact']

/** What a reviewer chose for a permission request, which its preview and fingerprint reflect. */
export interface AccessRequestOutcomeChoice {
  outcome: AccessRequestApplyOutcome
  /** Where a `grant` outcome applies; as the request asked when not given. */
  appliesIn?: AccessRequestGrantPlace
}

export type AccessRequestPreview = Omit<
  AccessRequestDecision,
  | 'resolutionKind'
  | 'group'
  | 'currentLimitCredits'
  | 'membership'
  | 'workspaceBudget'
  | 'outcome'
  | 'appliesIn'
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
        /** The outcomes this item and place allow, the one that gives what was asked first. */
        outcomes: AccessRequestApplyOutcome[]
        appliesIn: AccessRequestGrantPlace | null
        grant: AccessRequestDecision['grant']
        /** Where a grant outcome applies; null for `policy` and for a fulfilled request. */
        grantPlaces: { appliesEverywhere: boolean; workspaceIds: string[] } | null
        /**
         * What a grant outcome gives: the requested item and each prerequisite it needs, which
         * lifts that restriction too. Null for `policy` and for a fulfilled request.
         */
        grantItems: { key: string; label: string; includedForKey: string | null }[] | null
        /**
         * For a grant outcome: everyone it would give the item to already has it and its
         * prerequisites there, so approving fulfills the request without writing a grant.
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
