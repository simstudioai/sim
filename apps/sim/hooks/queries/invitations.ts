import { toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { extractValidationIssues } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import type { ContractBodyInput } from '@/lib/api/contracts'
import {
  acceptInvitationContract,
  type BatchInvitationResult as BatchInvitationResultContract,
  type BatchWorkspaceInvitationBody,
  batchWorkspaceInvitationsContract,
  cancelInvitationContract,
  getInvitationContract,
  type InvitationJoinOutcome,
  listMyInvitationsContract,
  listWorkspaceInvitationsContract,
  type MyInvitation,
  type PendingInvitationRow,
  rejectInvitationContract,
  removeWorkspaceMemberContract,
  resendInvitationContract,
} from '@/lib/api/contracts/invitations'
import {
  updateWorkspacePermissionsContract,
  type WorkspaceMember,
  type WorkspacePermissions,
  type WorkspacesResponse,
} from '@/lib/api/contracts/workspaces'
import { organizationKeys } from '@/hooks/queries/organization'
import { refreshSessionQuery } from '@/hooks/queries/session'
import { accessRequestKeys } from '@/hooks/queries/utils/access-request-keys'
import { workspaceCredentialKeys } from '@/hooks/queries/utils/credential-keys'
import { subscriptionKeys } from '@/hooks/queries/utils/subscription-keys'
import { LEAVE_WORKSPACE_MUTATION_KEY, workspaceKeys } from '@/hooks/queries/workspace'
import { workspaceHostKeys } from '@/hooks/queries/workspace-host'

export const invitationKeys = {
  all: ['invitations'] as const,
  lists: () => [...invitationKeys.all, 'list'] as const,
  list: (workspaceId: string) => [...invitationKeys.lists(), workspaceId] as const,
  details: () => [...invitationKeys.all, 'detail'] as const,
  /**
   * Scoped by viewer: the response is viewer-dependent (the join preview is
   * invitee-only, and authorization differs per account), so a cached entry
   * must never be reused across a sign-out/sign-in on the same invite link —
   * doing so would let a stale "nothing moves" preview become the disclosure
   * basis for a different user.
   */
  detail: (invitationId: string, token: string | null, viewerId: string | null) =>
    [...invitationKeys.details(), invitationId, token ?? '', viewerId ?? ''] as const,
  mine: () => [...invitationKeys.all, 'mine'] as const,
}

const WORKSPACE_INVITATION_LIST_STALE_TIME = 30 * 1000
const INVITATION_DETAILS_STALE_TIME = 30 * 1000

async function fetchInvitationDetails(
  invitationId: string,
  token: string | null,
  signal?: AbortSignal
) {
  return requestJson(getInvitationContract, {
    params: { id: invitationId },
    query: { token: token ?? undefined },
    signal,
  })
}

/**
 * Fetches an invitation (with the invitee-only join preview) for the accept
 * screen. `retry: false` preserves one-shot semantics — 403/404/expired
 * responses drive UX states and must surface immediately, not after backoff.
 */
export function useInvitationDetails(
  invitationId: string | undefined,
  token: string | null,
  viewerId: string | null,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: invitationKeys.detail(invitationId ?? '', token, viewerId),
    queryFn: ({ signal }) => fetchInvitationDetails(invitationId as string, token, signal),
    enabled: Boolean(invitationId) && (options?.enabled ?? true),
    staleTime: INVITATION_DETAILS_STALE_TIME,
    retry: false,
  })
}

export interface WorkspaceInvitation {
  email: string
  permissionType: 'admin' | 'write' | 'read'
  isPendingInvitation: boolean
  isExternal: boolean
  invitationId?: string
  /** Absent unless the viewer may manage the workspace; the copy-link action is gated on it. */
  token?: string
}

async function fetchPendingInvitations(
  workspaceId: string,
  signal?: AbortSignal
): Promise<WorkspaceInvitation[]> {
  const data = await requestJson(listWorkspaceInvitationsContract, { signal })

  return (
    data.invitations
      /** The server returns pending rows only; the status check stays as a cheap contract guard. */
      ?.filter(
        (inv: PendingInvitationRow) => inv.status === 'pending' && inv.workspaceId === workspaceId
      )
      .map((inv: PendingInvitationRow) => ({
        email: inv.email,
        permissionType: inv.permission,
        isPendingInvitation: true,
        isExternal: inv.membershipIntent === 'external',
        invitationId: inv.id,
        token: inv.token,
      })) || []
  )
}

export function pendingInvitationsQueryOptions(workspaceId: string) {
  return queryOptions({
    queryKey: invitationKeys.list(workspaceId),
    queryFn: ({ signal }) => fetchPendingInvitations(workspaceId, signal),
    staleTime: WORKSPACE_INVITATION_LIST_STALE_TIME,
    retryOnMount: true,
  })
}

/**
 * Fetches pending invitations for a workspace.
 * @param workspaceId - The workspace ID to fetch invitations for
 */
export function usePendingInvitations(workspaceId: string | undefined) {
  return useQuery({
    ...pendingInvitationsQueryOptions(workspaceId ?? ''),
    enabled: Boolean(workspaceId),
    placeholderData: keepPreviousData,
  })
}

const MY_INVITATIONS_STALE_TIME = 30 * 1000

async function fetchMyPendingInvitations(signal?: AbortSignal): Promise<MyInvitation[]> {
  const data = await requestJson(listMyInvitationsContract, { signal })
  return data.invitations
}

/**
 * Pending invitations addressed to the signed-in account, for the workspace
 * switcher's Invitations section. The switcher menu-item mounts this on
 * dropdown open (so it fetches then); the modal passes `enabled: open` so it
 * does not fetch on every app load for the majority of users who have none.
 */
export function useMyPendingInvitations(enabled = true) {
  return useQuery({
    queryKey: invitationKeys.mine(),
    queryFn: ({ signal }) => fetchMyPendingInvitations(signal),
    enabled,
    staleTime: MY_INVITATIONS_STALE_TIME,
  })
}

/**
 * Accepts one of the session user's pending invitations in-app. No token —
 * acceptance is bound to the session email, which is exactly what makes this
 * path immune to the wrong-browser-account problem of the email link.
 *
 * Invalidations mirror the email-link accept path (`use-oauth-return` /
 * `invite.tsx`): accepting an org invite can convert the plan, reconcile
 * seats, sync usage, and set the active organization server-side, so the
 * workspace list, org, credentials, subscription/usage, AND the session must
 * all refresh — otherwise billing widgets and the create-workspace target
 * (which reads the active org) stay stale until a reload.
 */
export function useAcceptMyInvitation() {
  const queryClient = useQueryClient()

  return useMutation({
    /**
     * `disclosedWorkspaceIds` echoes the migration the caller actually showed the
     * invitee, so acceptance rejects if the sweep set changed since. Omitting it
     * would silently skip that guard — the in-app path must supply it for the
     * same reason the emailed `/invite` page does.
     */
    mutationFn: async ({
      invitationId,
      disclosedWorkspaceIds,
      disclosedOutcome,
    }: {
      invitationId: string
      disclosedWorkspaceIds?: string[]
      disclosedOutcome?: InvitationJoinOutcome
    }) =>
      requestJson(acceptInvitationContract, {
        params: { id: invitationId },
        body: { disclosedWorkspaceIds, disclosedOutcome },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: workspaceKeys.lists() })
      queryClient.invalidateQueries({ queryKey: organizationKeys.all })
      queryClient.invalidateQueries({ queryKey: workspaceCredentialKeys.all })
      queryClient.invalidateQueries({ queryKey: subscriptionKeys.all })
      void refreshSessionQuery(queryClient)
    },
    // Refresh the list on failure too, so a row that failed terminally
    // (expired / already-processed since the list loaded) drops instead of
    // lingering as a re-clickable dead row.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: invitationKeys.mine() })
    },
  })
}

/** Declines one of the session user's pending invitations in-app. */
export function useDeclineMyInvitation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ invitationId }: { invitationId: string }) =>
      requestJson(rejectInvitationContract, { params: { id: invitationId }, body: {} }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: invitationKeys.mine() })
    },
  })
}

type SendInvitationsParams = Omit<BatchWorkspaceInvitationBody, 'organizationId'> & {
  organizationId?: string | null
}

type SendInvitationsResult = Pick<
  BatchInvitationResultContract,
  'successful' | 'added' | 'failed' | 'requested'
>

/**
 * Sends invitations for one or more workspaces. Existing organization members
 * are added directly (no acceptance) and reported in `added`; everyone else
 * receives a single pending invitation covering every selected workspace and
 * is reported in `successful`. Where the inviter's group requires approval,
 * each invitation becomes a request reported in `requested`.
 */
export function useSendWorkspaceInvitations() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      workspaceIds,
      emails,
      permission,
      membership,
      organizationId,
    }: SendInvitationsParams): Promise<SendInvitationsResult> => {
      const result = await requestJson(batchWorkspaceInvitationsContract, {
        body: {
          workspaceIds,
          emails,
          permission,
          membership,
          organizationId: organizationId ?? undefined,
        },
      })

      return {
        successful: result.successful,
        added: result.added,
        failed: result.failed,
        requested: result.requested,
      }
    },
    onSettled: (_data, _error, variables) => {
      /** An invitation needing approval files a request the queue and discovery show. */
      queryClient.invalidateQueries({ queryKey: accessRequestKeys.lists() })
      queryClient.invalidateQueries({ queryKey: accessRequestKeys.discoveries() })
      for (const workspaceId of variables.workspaceIds) {
        queryClient.invalidateQueries({ queryKey: invitationKeys.list(workspaceId) })
        queryClient.invalidateQueries({ queryKey: workspaceKeys.permissions(workspaceId) })
        queryClient.invalidateQueries({ queryKey: workspaceHostKeys.detail(workspaceId) })
        queryClient.invalidateQueries({ queryKey: workspaceKeys.members(workspaceId) })
      }
      if (variables.organizationId) {
        queryClient.invalidateQueries({
          queryKey: organizationKeys.roster(variables.organizationId),
        })
        queryClient.invalidateQueries({
          queryKey: organizationKeys.billing(variables.organizationId),
        })
        queryClient.invalidateQueries({
          queryKey: organizationKeys.detail(variables.organizationId),
        })
      }
    },
  })
}

interface CancelInvitationParams {
  invitationId: string
  workspaceId: string
  organizationId?: string | null
}

/**
 * Withdraws one workspace's grant from a pending invitation.
 *
 * Scoped to `workspaceId` because an invitation can span several workspaces and
 * a workspace's member list only has authority over its own access. The
 * invitation is cancelled outright only when this was its last grant — see
 * `useCancelInvitation` in `organization.ts` for revoking an entire invitation.
 */
export function useCancelWorkspaceInvitation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ invitationId, workspaceId }: CancelInvitationParams) => {
      return requestJson(cancelInvitationContract, {
        params: { id: invitationId },
        query: { workspaceId },
      })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: invitationKeys.list(variables.workspaceId),
      })
      if (variables.organizationId) {
        queryClient.invalidateQueries({
          queryKey: organizationKeys.roster(variables.organizationId),
        })
        queryClient.invalidateQueries({
          queryKey: organizationKeys.billing(variables.organizationId),
        })
      }
    },
  })
}

interface ResendInvitationParams {
  invitationId: string
  workspaceId: string
}

/**
 * Resends a pending workspace invitation email.
 * Invalidates the invitation list cache on success.
 */
export function useResendWorkspaceInvitation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ invitationId }: ResendInvitationParams) => {
      return requestJson(resendInvitationContract, {
        params: { id: invitationId },
      })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: invitationKeys.list(variables.workspaceId),
      })
    },
  })
}

type RemoveMemberParams = ContractBodyInput<typeof removeWorkspaceMemberContract> & {
  userId: string
  organizationId?: string | null
}

/**
 * Removes a member from a workspace. The member drops out of the cached teammate and member
 * lists at once and comes back only if the server refuses the removal.
 */
export function useRemoveWorkspaceMember() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ userId, workspaceId }: RemoveMemberParams) => {
      return requestJson(removeWorkspaceMemberContract, {
        params: { id: userId },
        body: { workspaceId },
      })
    },
    onMutate: async ({ userId, workspaceId }) => {
      const permissionsKey = workspaceKeys.permissions(workspaceId)
      const membersKey = workspaceKeys.members(workspaceId)
      await Promise.all([
        queryClient.cancelQueries({ queryKey: permissionsKey }),
        queryClient.cancelQueries({ queryKey: membersKey }),
      ])
      const previousPermissions = queryClient.getQueryData<WorkspacePermissions>(permissionsKey)
      const previousMembers = queryClient.getQueryData<WorkspaceMember[]>(membersKey)
      if (previousPermissions?.users.some((user) => user.userId === userId)) {
        queryClient.setQueryData<WorkspacePermissions>(permissionsKey, {
          ...previousPermissions,
          users: previousPermissions.users.filter((user) => user.userId !== userId),
          total: previousPermissions.total - 1,
        })
      }
      if (previousMembers) {
        queryClient.setQueryData<WorkspaceMember[]>(
          membersKey,
          previousMembers.filter((member) => member.userId !== userId)
        )
      }
      return { previousPermissions, previousMembers }
    },
    onError: (_error, { workspaceId }, context) => {
      if (context?.previousPermissions)
        queryClient.setQueryData(
          workspaceKeys.permissions(workspaceId),
          context.previousPermissions
        )
      if (context?.previousMembers)
        queryClient.setQueryData(workspaceKeys.members(workspaceId), context.previousMembers)
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: workspaceKeys.permissions(variables.workspaceId),
      })
      queryClient.invalidateQueries({
        queryKey: workspaceHostKeys.detail(variables.workspaceId),
      })
      queryClient.invalidateQueries({
        queryKey: workspaceKeys.members(variables.workspaceId),
      })
      queryClient.invalidateQueries({
        queryKey: workspaceCredentialKeys.all,
      })
      if (variables.organizationId) {
        queryClient.invalidateQueries({
          queryKey: organizationKeys.roster(variables.organizationId),
        })
      }
    },
  })
}

type LeaveWorkspaceParams = ContractBodyInput<typeof removeWorkspaceMemberContract> & {
  userId: string
}

function withoutWorkspace(list: WorkspacesResponse | undefined, workspaceId: string) {
  if (!list?.workspaces.some((ws) => ws.id === workspaceId)) return list
  return {
    ...list,
    workspaces: list.workspaces.filter((ws) => ws.id !== workspaceId),
    pinnedWorkspaceIds: list.pinnedWorkspaceIds.filter((id) => id !== workspaceId),
  }
}

/**
 * Allows the current user to leave a workspace. The workspace drops out of every cached
 * workspace list at once and comes back only if the server refuses the leave.
 *
 * Leaving the open workspace moves to the next one, and the visit that records re-fetches the
 * list, which can land before the leave commits and carry the workspace back.
 * `useOrderedWorkspacesQuery` hides it while the leave is pending, success removes it again,
 * and the leave stays pending until its own list re-fetch has settled.
 */
export function useLeaveWorkspace() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationKey: LEAVE_WORKSPACE_MUTATION_KEY,
    mutationFn: async ({ userId, workspaceId }: LeaveWorkspaceParams) => {
      return requestJson(removeWorkspaceMemberContract, {
        params: { id: userId },
        body: { workspaceId },
      })
    },
    onMutate: async ({ workspaceId }) => {
      await queryClient.cancelQueries({ queryKey: workspaceKeys.lists() })
      const previousLists = queryClient.getQueriesData<WorkspacesResponse>({
        queryKey: workspaceKeys.lists(),
      })
      queryClient.setQueriesData<WorkspacesResponse>({ queryKey: workspaceKeys.lists() }, (old) =>
        withoutWorkspace(old, workspaceId)
      )
      return { previousLists }
    },
    onError: (_error, _variables, context) => {
      for (const [queryKey, data] of context?.previousLists ?? []) {
        queryClient.setQueryData(queryKey, data)
      }
    },
    onSuccess: (_data, { workspaceId }) => {
      queryClient.setQueriesData<WorkspacesResponse>({ queryKey: workspaceKeys.lists() }, (old) =>
        withoutWorkspace(old, workspaceId)
      )
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: workspaceKeys.permissions(variables.workspaceId),
      })
      queryClient.invalidateQueries({
        queryKey: workspaceKeys.detail(variables.workspaceId),
      })
      return queryClient.invalidateQueries({ queryKey: workspaceKeys.lists() })
    },
  })
}

type UpdatePermissionsParams = {
  workspaceId: string
  organizationId?: string
} & ContractBodyInput<typeof updateWorkspacePermissionsContract>

export function useUpdateWorkspacePermissions() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ workspaceId, updates }: UpdatePermissionsParams) => {
      return requestJson(updateWorkspacePermissionsContract, {
        params: { id: workspaceId },
        body: { updates },
      })
    },
    /**
     * The route rejects a role change whose target is no longer a member, or
     * whose standing changed mid-request. Surfaced here rather than per caller
     * so the invalidation below cannot silently revert the control the user
     * just moved with no explanation.
     */
    onError: (error) => {
      /**
       * `requestJson` validates the body against the contract before it fetches,
       * so a contract failure arrives as a raw `ZodError` whose `message` is the
       * serialized issue array. Read the issue instead, which is where the
       * authored message lives on both that path and the server's `details`.
       */
      const issue = extractValidationIssues(error)[0]?.message
      toast.error('Failed to update role', {
        description: issue ?? getErrorMessage(error, 'Try again.'),
      })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({
        queryKey: workspaceKeys.permissions(variables.workspaceId),
      })
      queryClient.invalidateQueries({
        queryKey: workspaceHostKeys.detail(variables.workspaceId),
      })
      if (variables.organizationId) {
        queryClient.invalidateQueries({
          queryKey: organizationKeys.roster(variables.organizationId),
        })
      }
    },
  })
}
