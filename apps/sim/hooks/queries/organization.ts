import { toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import {
  hashKey,
  type InfiniteData,
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { requestJson } from '@/lib/api/client/request'
import type { ContractBodyInput, ContractJsonResponse } from '@/lib/api/contracts'
import {
  cancelInvitationContract,
  resendInvitationContract,
  updateInvitationContract,
} from '@/lib/api/contracts/invitations'
import {
  createOrganizationContract,
  getMemberRemovalImpactContract,
  getOrganizationContract,
  getOrganizationDefaultMemberUsageLimitContract,
  getOrganizationMemberUsageLimitContract,
  getOrganizationRosterContract,
  getOrganizationRosterMemberContract,
  type OrganizationBillingSummary,
  type OrganizationMemberUsageLimitData,
  type OrganizationRoster,
  type RemovalImpactCredential,
  removeOrganizationMemberContract,
  type RosterMember,
  transferOwnershipContract,
  updateOrganizationContract,
  updateOrganizationDefaultMemberUsageLimitContract,
  updateOrganizationMemberRoleContract,
  updateOrganizationMemberUsageLimitContract,
  updateOrganizationUsageLimitContract,
} from '@/lib/api/contracts/organization'
import { client } from '@/lib/auth/client'
import { accessGrantKeys } from '@/hooks/queries/utils/access-grant-keys'
import { accessRequestKeys } from '@/hooks/queries/utils/access-request-keys'
import { workspaceCredentialKeys } from '@/hooks/queries/utils/credential-keys'
import { organizationKeys } from '@/hooks/queries/utils/organization-keys'
import { organizationUsageKeys } from '@/hooks/queries/utils/organization-usage-keys'
import { subscriptionKeys } from '@/hooks/queries/utils/subscription-keys'
import { workspaceKeys } from '@/hooks/queries/workspace'

const invitationListsKey = ['invitations', 'list'] as const

const ORGANIZATION_ROSTER_STALE_TIME = 30 * 1000
const ORGANIZATION_DETAIL_STALE_TIME = 30 * 1000
const ORGANIZATION_MEMBER_USAGE_LIMIT_STALE_TIME = 30 * 1000
/**
 * Zero: removal impact is a consent disclosure, so every dialog open must
 * refetch — a cached list may omit credentials added moments ago, and the
 * dialog holds its confirm on `isFetching` until fresh data lands.
 */
const ORGANIZATION_REMOVAL_IMPACT_STALE_TIME = 0

export { organizationKeys }

/** Revalidates organization membership and chat policy through the shared authorized read. */
export function useOrganizationSummary(
  organizationId: string,
  options?: { enabled?: boolean; refetchOnMount?: 'always' }
) {
  return useQuery({
    enabled: options?.enabled ?? true,
    refetchOnMount: options?.refetchOnMount ?? true,
    queryKey: organizationKeys.summary(organizationId),
    queryFn: ({ signal }) =>
      requestJson(getOrganizationContract, {
        params: { id: organizationId },
        query: { include: 'chat-access' },
        signal,
      }),
    staleTime: ORGANIZATION_DETAIL_STALE_TIME,
    refetchInterval: ORGANIZATION_DETAIL_STALE_TIME,
    refetchOnWindowFocus: true,
  })
}

export type { RosterMember }

const ORGANIZATION_ROSTER_PAGE_SIZE = 50

type OrganizationRosterPage = ContractJsonResponse<typeof getOrganizationRosterContract>

/** One roster: the people of every loaded page, the rest from the first page, which carries it. */
function selectOrganizationRoster(data: InfiniteData<OrganizationRosterPage>): OrganizationRoster {
  const [first] = data.pages
  return { ...first.data, members: data.pages.flatMap((page) => page.data.members) }
}

export function organizationRosterQueryOptions(orgId: string, search = '') {
  return infiniteQueryOptions({
    queryKey: organizationKeys.rosterSearch(orgId, search),
    queryFn: ({ pageParam, signal }) =>
      requestJson(getOrganizationRosterContract, {
        params: { id: orgId },
        query: {
          limit: ORGANIZATION_ROSTER_PAGE_SIZE,
          cursor: pageParam,
          search: search || undefined,
        },
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: ORGANIZATION_ROSTER_STALE_TIME,
  })
}

/**
 * The organization roster a page of people at a time, searched on the server. A new search keeps
 * the current rows on screen until it answers; another organization never shows this one's.
 */
export function useOrganizationRoster(
  orgId: string | undefined | null,
  search = '',
  options: { enabled?: boolean } = {}
) {
  return useInfiniteQuery({
    ...organizationRosterQueryOptions(orgId ?? '', search),
    select: selectOrganizationRoster,
    enabled: Boolean(orgId) && (options.enabled ?? true),
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === orgId ? previous : undefined,
  })
}

/**
 * The people who can open one workspace and the invitations offering it, a page at a time and
 * searched on the server. A new search keeps the current rows until it answers.
 */
export function useWorkspaceRoster(orgId: string, workspaceId: string, search: string) {
  return useInfiniteQuery({
    queryKey: organizationKeys.rosterWorkspace(orgId, workspaceId, search),
    queryFn: ({ pageParam, signal }) =>
      requestJson(getOrganizationRosterContract, {
        params: { id: orgId },
        query: {
          limit: ORGANIZATION_ROSTER_PAGE_SIZE,
          cursor: pageParam,
          search: search || undefined,
          workspaceId,
        },
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: ORGANIZATION_ROSTER_STALE_TIME,
    select: selectOrganizationRoster,
    placeholderData: (previous, previousQuery) =>
      previousQuery &&
      hashKey(previousQuery.queryKey.slice(0, -1)) ===
        hashKey(organizationKeys.rosterWorkspaceScope(orgId, workspaceId))
        ? previous
        : undefined,
  })
}

/** One person of the roster and every workspace they can open. */
export function useOrganizationRosterMember(orgId: string, userId: string) {
  return useQuery({
    queryKey: organizationKeys.rosterMember(orgId, userId),
    queryFn: async ({ signal }) => {
      const response = await requestJson(getOrganizationRosterMemberContract, {
        params: { id: orgId, userId },
        signal,
      })
      return response.data
    },
    staleTime: ORGANIZATION_ROSTER_STALE_TIME,
  })
}

async function fetchMemberRemovalImpact(
  orgId: string,
  userId: string,
  signal?: AbortSignal
): Promise<RemovalImpactCredential[]> {
  const data = await requestJson(getMemberRemovalImpactContract, {
    params: { id: orgId },
    query: { userId },
    signal,
  })
  return data.credentials
}

/**
 * Identity-bound credentials the target user owns in organization workspaces —
 * the set that stops working after removal. Fetched lazily while the
 * remove-member dialog is open.
 */
export function useMemberRemovalImpact(
  orgId: string | undefined | null,
  userId: string | undefined | null,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: organizationKeys.removalImpact(orgId ?? '', userId ?? ''),
    queryFn: ({ signal }) => fetchMemberRemovalImpact(orgId as string, userId as string, signal),
    enabled: Boolean(orgId) && Boolean(userId) && (options?.enabled ?? true),
    staleTime: ORGANIZATION_REMOVAL_IMPACT_STALE_TIME,
  })
}

/**
 * Fetch a specific organization by ID.
 *
 * `getFullOrganization` defaults to the active organization when no
 * `organizationId` is supplied; passing `orgId` through scopes the result to the
 * requested org so it is cached under the correct `organizationKeys.detail(orgId)`
 * (no cross-org cache collision). The active-org caller passes the active org's
 * id, so its behavior is unchanged.
 */
async function fetchOrganization(orgId: string, signal?: AbortSignal) {
  const response = await client.organization.getFullOrganization({
    query: { organizationId: orgId },
    fetchOptions: { signal },
  })
  if (response.error) {
    throw new Error(response.error.message || 'Failed to load organization')
  }
  return response.data
}

export function organizationDetailQueryOptions(orgId: string) {
  return queryOptions({
    queryKey: organizationKeys.detail(orgId),
    queryFn: ({ signal }) => fetchOrganization(orgId, signal),
    staleTime: ORGANIZATION_DETAIL_STALE_TIME,
  })
}

export function useOrganization(orgId: string) {
  return useQuery({
    ...organizationDetailQueryOptions(orgId),
    enabled: !!orgId,
  })
}

interface RenameOrganizationParams {
  orgId: string
  name: string
}

/**
 * Renames an organization. The organization surface reads its identity from the
 * server layout, so a successful rename also refreshes the route.
 */
export function useRenameOrganization() {
  const queryClient = useQueryClient()
  const router = useRouter()

  return useMutation({
    mutationFn: ({ orgId, name }: RenameOrganizationParams) =>
      requestJson(updateOrganizationContract, { params: { id: orgId }, body: { name } }),
    onSuccess: () => router.refresh(),
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: organizationKeys.detail(variables.orgId) })
      queryClient.invalidateQueries({ queryKey: organizationKeys.lists() })
    },
  })
}

/**
 * Update organization usage limit mutation with optimistic updates
 */
type UpdateOrganizationUsageLimitParams = Pick<
  ContractBodyInput<typeof updateOrganizationUsageLimitContract>,
  'organizationId' | 'limit'
>

export function useUpdateOrganizationUsageLimit() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ organizationId, limit }: UpdateOrganizationUsageLimitParams) => {
      return requestJson(updateOrganizationUsageLimitContract, {
        body: { context: 'organization', organizationId, limit },
      })
    },
    onMutate: async ({ organizationId, limit }) => {
      await queryClient.cancelQueries({
        queryKey: organizationKeys.billing(organizationId),
      })
      const previousBillingSummary = queryClient.getQueryData(
        organizationKeys.billingSummary(organizationId)
      )

      queryClient.setQueryData<{
        success: true
        data: OrganizationBillingSummary
      }>(organizationKeys.billingSummary(organizationId), (old) =>
        old
          ? {
              ...old,
              data: { ...old.data, totalUsageLimit: limit },
            }
          : old
      )

      return {
        previousBillingSummary,
        organizationId,
      }
    },
    onError: (_err, _variables, context) => {
      if (context?.previousBillingSummary && context?.organizationId) {
        queryClient.setQueryData(
          organizationKeys.billingSummary(context.organizationId),
          context.previousBillingSummary
        )
      }
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: organizationKeys.billing(variables.organizationId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.subscription(variables.organizationId),
      })
      /** The Insights headline states the same allowance. */
      queryClient.invalidateQueries({
        queryKey: organizationUsageKeys.overviews(variables.organizationId),
      })
    },
  })
}

/**
 * Remove member mutation
 */
interface RemoveMemberParams {
  memberId: string
  orgId: string
}

export function useRemoveMember() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ memberId, orgId }: RemoveMemberParams) => {
      return requestJson(removeOrganizationMemberContract, {
        params: { id: orgId, memberId },
      })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: organizationKeys.detail(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.billing(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.memberUsage(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.subscription(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.roster(variables.orgId),
      })
      queryClient.invalidateQueries({ queryKey: organizationKeys.lists() })
      queryClient.invalidateQueries({ queryKey: subscriptionKeys.all })
      queryClient.invalidateQueries({ queryKey: workspaceKeys.all })
      queryClient.invalidateQueries({ queryKey: workspaceCredentialKeys.all })
      queryClient.invalidateQueries({ queryKey: invitationListsKey })
      /** Leaving the organization takes a person off its grants. */
      queryClient.invalidateQueries({ queryKey: accessGrantKeys.all })
    },
  })
}

interface UpdateMemberRoleParams {
  orgId: string
  userId: string
  role: ContractBodyInput<typeof updateOrganizationMemberRoleContract>['role']
}

export function useUpdateOrganizationMemberRole() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ orgId, userId, role }: UpdateMemberRoleParams) => {
      return requestJson(updateOrganizationMemberRoleContract, {
        params: { id: orgId, memberId: userId },
        body: { role },
      })
    },
    onError: (error) => {
      toast.error('Failed to update role', { description: getErrorMessage(error, 'Try again.') })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: organizationKeys.detail(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.roster(variables.orgId),
      })
    },
  })
}

async function fetchOrganizationMemberUsageLimit(
  orgId: string,
  userId: string,
  signal?: AbortSignal
): Promise<OrganizationMemberUsageLimitData> {
  const response = await requestJson(getOrganizationMemberUsageLimitContract, {
    params: { id: orgId, memberId: userId },
    signal,
  })
  return response.data
}

/**
 * Hook to fetch a single member's per-org credit usage + cap (values in credits).
 * Lazily enabled so it only fires while a modal that shows it is open.
 */
export function useOrganizationMemberUsageLimit(orgId?: string, userId?: string, enabled = true) {
  return useQuery({
    queryKey: organizationKeys.memberUsageLimit(orgId ?? '', userId ?? ''),
    queryFn: ({ signal }) =>
      fetchOrganizationMemberUsageLimit(orgId as string, userId as string, signal),
    enabled: Boolean(orgId) && Boolean(userId) && enabled,
    staleTime: ORGANIZATION_MEMBER_USAGE_LIMIT_STALE_TIME,
  })
}

interface UpdateMemberUsageLimitParams {
  orgId: string
  userId: string
  creditLimit: ContractBodyInput<typeof updateOrganizationMemberUsageLimitContract>['creditLimit']
}

/** Open access-request previews refetch too: their fingerprint includes the member's cap. */
export function useUpdateOrganizationMemberUsageLimit() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ orgId, userId, creditLimit }: UpdateMemberUsageLimitParams) => {
      return requestJson(updateOrganizationMemberUsageLimitContract, {
        params: { id: orgId, memberId: userId },
        body: { creditLimit },
      })
    },
    /** Returned, so the modal closes on the refetched limit and never reopens on the old one. */
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: accessRequestKeys.organizationDetails(variables.orgId),
      })
      return queryClient.invalidateQueries({
        queryKey: organizationKeys.memberUsageLimit(variables.orgId, variables.userId),
      })
    },
  })
}

/**
 * The organization's default member credit cap (credits), read while its modal is open.
 * Refetched on every open, since the modal seeds an editable draft from it.
 */
export function useOrganizationDefaultMemberUsageLimit(orgId: string) {
  return useQuery({
    queryKey: organizationKeys.defaultMemberUsageLimit(orgId),
    queryFn: async ({ signal }) => {
      const response = await requestJson(getOrganizationDefaultMemberUsageLimitContract, {
        params: { id: orgId },
        signal,
      })
      return response.data
    },
    enabled: Boolean(orgId),
    staleTime: ORGANIZATION_MEMBER_USAGE_LIMIT_STALE_TIME,
    // rq-lint-allow: the modal seeds an editable draft from it, so every open reads it fresh
    refetchOnMount: 'always',
    /** A background refetch would remount the modal's form and drop an edit in progress. */
    refetchOnWindowFocus: false,
  })
}

interface UpdateDefaultMemberUsageLimitParams {
  orgId: string
  creditLimit: ContractBodyInput<
    typeof updateOrganizationDefaultMemberUsageLimitContract
  >['creditLimit']
}

/**
 * Every member on the default changes with it, so member caps refetch too, and so do open
 * access-request previews, whose fingerprint includes the default.
 */
export function useUpdateOrganizationDefaultMemberUsageLimit() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ orgId, creditLimit }: UpdateDefaultMemberUsageLimitParams) => {
      return requestJson(updateOrganizationDefaultMemberUsageLimitContract, {
        params: { id: orgId },
        body: { creditLimit },
      })
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: organizationKeys.defaultMemberUsageLimit(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.memberUsageLimits(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: accessRequestKeys.organizationDetails(variables.orgId),
      })
    },
  })
}

type TransferOwnershipParams = {
  orgId: string
} & ContractBodyInput<typeof transferOwnershipContract>

export function useTransferOwnership() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ orgId, newOwnerUserId, alsoLeave = false }: TransferOwnershipParams) => {
      return requestJson(transferOwnershipContract, {
        params: { id: orgId },
        body: { newOwnerUserId, alsoLeave },
      })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: organizationKeys.detail(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.roster(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.billing(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.subscription(variables.orgId),
      })
      /** The default credit limit covers everyone but the owner, so both people's caps change. */
      queryClient.invalidateQueries({
        queryKey: organizationKeys.memberUsageLimits(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: accessRequestKeys.organizationDetails(variables.orgId),
      })
      queryClient.invalidateQueries({ queryKey: organizationKeys.lists() })
      queryClient.invalidateQueries({ queryKey: subscriptionKeys.all })
      queryClient.invalidateQueries({ queryKey: workspaceKeys.lists() })
    },
  })
}

type UpdateInvitationParams = {
  orgId: string
  invitationId: string
} & ContractBodyInput<typeof updateInvitationContract>

export function useUpdateInvitation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ invitationId, role, grants }: UpdateInvitationParams) => {
      return requestJson(updateInvitationContract, {
        params: { id: invitationId },
        body: { role, grants },
      })
    },
    onError: (error) => {
      toast.error('Failed to update invitation', {
        description: getErrorMessage(error, 'Try again.'),
      })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: organizationKeys.detail(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.roster(variables.orgId),
      })
    },
  })
}

/**
 * Revokes an entire pending invitation, including every workspace it grants.
 *
 * Sends no workspace scope, so the route requires authority over all of it —
 * organization admin, or admin of every granted workspace. To withdraw a single
 * workspace's access instead, use `useCancelWorkspaceInvitation`.
 */
interface CancelInvitationParams {
  invitationId: string
  orgId: string
}

export function useCancelInvitation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ invitationId }: CancelInvitationParams) => {
      return requestJson(cancelInvitationContract, {
        params: { id: invitationId },
        query: {},
      })
    },
    onError: (error) => {
      toast.error('Failed to revoke invitation', {
        description: getErrorMessage(error, 'Try again.'),
      })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: organizationKeys.detail(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.roster(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.billing(variables.orgId),
      })
      queryClient.invalidateQueries({ queryKey: organizationKeys.lists() })
      queryClient.invalidateQueries({ queryKey: invitationListsKey })
    },
  })
}

/**
 * Resend invitation mutation
 */
interface ResendInvitationParams {
  invitationId: string
  orgId: string
}

export function useResendInvitation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ invitationId }: ResendInvitationParams) => {
      return requestJson(resendInvitationContract, {
        params: { id: invitationId },
      })
    },
    onError: (error) => {
      toast.error('Failed to resend invitation', {
        description: getErrorMessage(error, 'Try again.'),
      })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: organizationKeys.detail(variables.orgId),
      })
      queryClient.invalidateQueries({
        queryKey: organizationKeys.roster(variables.orgId),
      })
    },
  })
}

/**
 * Create organization mutation
 */
type CreateOrganizationParams = Pick<
  ContractBodyInput<typeof createOrganizationContract>,
  'slug'
> & {
  name: string
}

export function useCreateOrganization() {
  const queryClient = useQueryClient()
  const router = useRouter()

  return useMutation({
    mutationFn: async ({ name, slug }: CreateOrganizationParams) => {
      const data = await requestJson(createOrganizationContract, {
        body: {
          name,
          slug: slug || name.toLowerCase().replace(/\s+/g, '-'),
        },
      })

      const { error } = await client.organization.setActive({
        organizationId: data.organizationId,
      })
      if (error) throw new Error(error.message || 'Failed to activate organization')

      return data
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: organizationKeys.lists() })
      queryClient.invalidateQueries({ queryKey: workspaceKeys.lists() })
      router.refresh()
    },
  })
}
