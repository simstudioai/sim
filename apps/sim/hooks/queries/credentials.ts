'use client'

import { type QueryKey, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import type { ContractBodyInput, ContractQueryInput } from '@/lib/api/contracts'
import {
  addWorkspaceCredentialMembersContract,
  createCredentialDraftContract,
  createWorkspaceCredentialContract,
  deleteWorkspaceCredentialContract,
  getCredentialWorkflowUsageContract,
  getSecretReferencesContract,
  getSecretUsageContract,
  getWorkspaceCredentialContract,
  leaveCredentialMembershipContract,
  listWorkspaceCredentialMembersContract,
  removeWorkspaceCredentialMemberContract,
  type SecretUsageScope,
  setWorkspaceCredentialMembersContract,
  updateWorkspaceCredentialContract,
  upsertWorkspaceCredentialMemberContract,
  type WorkspaceCredential,
  type WorkspaceCredentialMember,
  type WorkspaceCredentialType,
} from '@/lib/api/contracts'
import {
  type CreateOrganizationCredentialDraftBody,
  createOrganizationCredentialDraftContract,
} from '@/lib/api/contracts/organization-credentials'
import { environmentKeys } from '@/hooks/queries/environment'
import { personalCredentialKeys } from '@/hooks/queries/personal-credentials'
import { workspaceCredentialKeys } from '@/hooks/queries/utils/credential-keys'
import { workspaceCredentialListQueryOptions } from '@/hooks/queries/utils/fetch-workspace-credentials'
import { invalidateSelectorQueries } from '@/hooks/queries/utils/selector-keys'

/**
 * Key prefix for OAuth credential queries.
 * Duplicated here to avoid circular imports with oauth/credentials.ts.
 */
const OAUTH_CREDENTIALS_KEY = ['oauthCredentials'] as const

const WORKSPACE_CREDENTIAL_DETAIL_STALE_TIME = 60 * 1000
const WORKSPACE_CREDENTIAL_MEMBER_LIST_STALE_TIME = 30 * 1000

export type { WorkspaceCredential, WorkspaceCredentialMember, WorkspaceCredentialType }

export function useWorkspaceCredentials(params: {
  workspaceId?: string
  type?: WorkspaceCredentialType
  providerId?: string
  enabled?: boolean
}) {
  const { workspaceId, type, providerId, enabled = true } = params

  return useQuery({
    ...workspaceCredentialListQueryOptions(workspaceId, type, providerId),
    enabled: Boolean(workspaceId) && enabled,
  })
}

export function useWorkspaceCredential(
  credentialId?: string,
  enabled = true,
  workspaceId?: string
) {
  return useQuery<WorkspaceCredential | null>({
    queryKey: workspaceCredentialKeys.detailForWorkspace(credentialId, workspaceId),
    queryFn: async ({ signal }) => {
      if (!credentialId) return null
      const data = await requestJson(getWorkspaceCredentialContract, {
        params: { id: credentialId },
        query: { workspaceId },
        signal,
      })
      return data.credential ?? null
    },
    enabled: Boolean(credentialId) && enabled,
    staleTime: WORKSPACE_CREDENTIAL_DETAIL_STALE_TIME,
    // The credential-detail form seeds editable name/description fields from
    // this data, so a background focus refetch during an edit could clobber
    // an unsaved draft. Off the desktop focus-refetch default; no-op on web.
    refetchOnWindowFocus: false,
  })
}

export function useCreateCredentialDraft() {
  return useMutation({
    mutationFn: async (
      payload:
        | ContractBodyInput<typeof createCredentialDraftContract>
        | CreateOrganizationCredentialDraftBody
    ) => {
      if ('organizationId' in payload)
        return requestJson(createOrganizationCredentialDraftContract, { body: payload })
      return requestJson(createCredentialDraftContract, { body: payload })
    },
  })
}

export function useCreateWorkspaceCredential() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (payload: ContractBodyInput<typeof createWorkspaceCredentialContract>) => {
      return requestJson(createWorkspaceCredentialContract, { body: payload })
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: personalCredentialKeys.lists() }),
        queryClient.invalidateQueries({
          queryKey: workspaceCredentialKeys.lists(),
        }),
        queryClient.invalidateQueries({
          queryKey: OAUTH_CREDENTIALS_KEY,
        }),
        queryClient.invalidateQueries({ queryKey: environmentKeys.all }),
        invalidateSelectorQueries(queryClient),
      ]),
  })
}

export function useUpdateWorkspaceCredential(workspaceId?: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (
      payload: {
        credentialId: string
      } & ContractBodyInput<typeof updateWorkspaceCredentialContract>
    ) => {
      // Forward the whole contract body rather than re-listing its fields: a
      // hand-maintained allowlist silently drops any field added to the
      // contract later, and the payload type makes that invisible to `tsc`.
      const { credentialId, ...body } = payload
      return requestJson(updateWorkspaceCredentialContract, {
        params: { id: credentialId },
        body,
        query: { workspaceId },
      })
    },
    onMutate: async (variables) => {
      await queryClient.cancelQueries({
        queryKey: workspaceCredentialKeys.detail(variables.credentialId),
      })
      await queryClient.cancelQueries({ queryKey: workspaceCredentialKeys.lists() })

      const previousLists = queryClient.getQueriesData<WorkspaceCredential[]>({
        queryKey: workspaceCredentialKeys.lists(),
      })
      const previousDetail = queryClient.getQueryData<WorkspaceCredential | null>(
        workspaceCredentialKeys.detailForWorkspace(variables.credentialId, workspaceId)
      )

      /** Applies the in-flight edit to one cached credential. */
      const withEdit = (cred: WorkspaceCredential): WorkspaceCredential => ({
        ...cred,
        ...(variables.displayName !== undefined ? { displayName: variables.displayName } : {}),
        ...(variables.description !== undefined
          ? { description: variables.description ?? null }
          : {}),
        ...(variables.unredacted !== undefined ? { unredacted: variables.unredacted } : {}),
      })

      /*
       * The detail cache is patched alongside the lists, not just cancelled: a
       * detail-backed editor compares its drafts against this entry to decide
       * whether it is dirty, so leaving it stale keeps the surface dirty after a
       * successful save until the `onSettled` refetch lands — long enough for
       * Discard to restore the pre-save value over the committed one.
       */
      queryClient.setQueryData<WorkspaceCredential | null>(
        workspaceCredentialKeys.detailForWorkspace(variables.credentialId, workspaceId),
        (old) => (old ? withEdit(old) : old)
      )

      queryClient.setQueriesData<WorkspaceCredential[]>(
        { queryKey: workspaceCredentialKeys.lists() },
        (old) => {
          if (!old) return old
          return old.map((cred) => (cred.id === variables.credentialId ? withEdit(cred) : cred))
        }
      )

      return { previousLists, previousDetail }
    },
    onError: (_err, variables, context) => {
      if (context?.previousLists) {
        for (const [queryKey, data] of context.previousLists) {
          queryClient.setQueryData(queryKey, data)
        }
      }
      if (context?.previousDetail !== undefined) {
        queryClient.setQueryData(
          workspaceCredentialKeys.detailForWorkspace(variables.credentialId, workspaceId),
          context.previousDetail
        )
      }
    },
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: personalCredentialKeys.lists() }),
        queryClient.invalidateQueries({
          queryKey: workspaceCredentialKeys.detail(variables.credentialId),
        }),
        queryClient.invalidateQueries({
          queryKey: workspaceCredentialKeys.lists(),
        }),
        queryClient.invalidateQueries({
          queryKey: OAUTH_CREDENTIALS_KEY,
        }),
        invalidateSelectorQueries(queryClient),
      ]),
  })
}

/** Deletes a workspace credential, disconnecting the account from every workflow that uses it. */
export function useDeleteWorkspaceCredential(workspaceId?: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (credentialId: string) => {
      return requestJson(deleteWorkspaceCredentialContract, {
        params: { id: credentialId },
        query: { workspaceId },
      })
    },
    onSettled: (_data, _error, credentialId) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: personalCredentialKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: workspaceCredentialKeys.detail(credentialId) }),
        queryClient.invalidateQueries({ queryKey: workspaceCredentialKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: OAUTH_CREDENTIALS_KEY }),
        queryClient.invalidateQueries({ queryKey: environmentKeys.all }),
        invalidateSelectorQueries(queryClient),
      ]),
  })
}

/**
 * Deployments change outside this page (someone redeploys a workflow in another tab), so every
 * dialog open refetches. The cached list stays in the query during that refetch; the dialog waits
 * for the settled result rather than painting it.
 */
const CREDENTIAL_WORKFLOW_USAGE_STALE_TIME = 0

/**
 * The disconnect dialog holds Disconnect while this is pending, so a hung scan must end. One
 * attempt, bounded: a failure shows "couldn't check" rather than retrying behind a disabled button.
 */
const CREDENTIAL_WORKFLOW_USAGE_TIMEOUT_MS = 15_000

async function fetchCredentialWorkflowUsage(
  credentialId: string,
  workspaceId: string,
  signal: AbortSignal
) {
  const controller = new AbortController()
  const forwardAbort = () => controller.abort(signal.reason)
  if (signal.aborted) forwardAbort()
  signal.addEventListener('abort', forwardAbort, { once: true })
  const timeout = setTimeout(
    () => controller.abort(new Error('Timed out checking which workflows use this account')),
    CREDENTIAL_WORKFLOW_USAGE_TIMEOUT_MS
  )
  try {
    return await requestJson(getCredentialWorkflowUsageContract, {
      params: { id: credentialId },
      query: { workspaceId },
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', forwardAbort)
  }
}

/**
 * Reads the deployed workflows in a workspace that use a credential, for the disconnect warning.
 * Only someone who may disconnect it (a credential admin) is authorized server-side.
 */
export function useCredentialWorkflowUsage(
  { credentialId, workspaceId }: { credentialId?: string; workspaceId?: string },
  enabled = true
) {
  return useQuery({
    queryKey: workspaceCredentialKeys.workflowUsage(credentialId, workspaceId),
    queryFn: ({ signal }) =>
      fetchCredentialWorkflowUsage(credentialId as string, workspaceId as string, signal),
    enabled: Boolean(credentialId && workspaceId) && enabled,
    staleTime: CREDENTIAL_WORKFLOW_USAGE_STALE_TIME,
    retry: false,
    // Each dialog open already refetches; a focus refetch would rerun the scan mid-decision.
    refetchOnWindowFocus: false,
  })
}

export function useWorkspaceCredentialMembers(credentialId?: string) {
  return useQuery<WorkspaceCredentialMember[]>({
    queryKey: workspaceCredentialKeys.members(credentialId),
    queryFn: async ({ signal }) => {
      if (!credentialId) return []
      const data = await requestJson(listWorkspaceCredentialMembersContract, {
        params: { id: credentialId },
        signal,
      })
      return data.members ?? []
    },
    enabled: Boolean(credentialId),
    staleTime: WORKSPACE_CREDENTIAL_MEMBER_LIST_STALE_TIME,
  })
}

export function useUpsertWorkspaceCredentialMember() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (
      payload: {
        credentialId: string
      } & ContractBodyInput<typeof upsertWorkspaceCredentialMemberContract>
    ) => {
      return requestJson(upsertWorkspaceCredentialMemberContract, {
        params: { id: payload.credentialId },
        body: {
          userId: payload.userId,
          role: payload.role,
        },
      })
    },
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: workspaceCredentialKeys.members(variables.credentialId),
        }),
        queryClient.invalidateQueries({
          queryKey: workspaceCredentialKeys.detail(variables.credentialId),
        }),
        invalidateSelectorQueries(queryClient),
      ]),
  })
}

/** Grants several people one role in one request; the result names who was refused and why. */
export function useAddWorkspaceCredentialMembers() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (
      payload: {
        credentialId: string
      } & ContractBodyInput<typeof addWorkspaceCredentialMembersContract>
    ) =>
      requestJson(addWorkspaceCredentialMembersContract, {
        params: { id: payload.credentialId },
        body: { userIds: payload.userIds, role: payload.role },
      }),
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: workspaceCredentialKeys.members(variables.credentialId),
        }),
        queryClient.invalidateQueries({
          queryKey: workspaceCredentialKeys.detail(variables.credentialId),
        }),
        invalidateSelectorQueries(queryClient),
      ]),
  })
}

export function useRemoveWorkspaceCredentialMember() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (
      payload: {
        credentialId: string
      } & ContractQueryInput<typeof removeWorkspaceCredentialMemberContract>
    ) => {
      return requestJson(removeWorkspaceCredentialMemberContract, {
        params: { id: payload.credentialId },
        query: { userId: payload.userId },
      })
    },
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: workspaceCredentialKeys.members(variables.credentialId),
        }),
        queryClient.invalidateQueries({
          queryKey: workspaceCredentialKeys.detail(variables.credentialId),
        }),
        invalidateSelectorQueries(queryClient),
      ]),
  })
}

/** Replaces a credential's explicit grants in one request, which applies all of them or none. */
export function useSetWorkspaceCredentialMembers() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (
      payload: {
        credentialId: string
      } & ContractBodyInput<typeof setWorkspaceCredentialMembersContract>
    ) =>
      requestJson(setWorkspaceCredentialMembersContract, {
        params: { id: payload.credentialId },
        body: { members: payload.members },
      }),
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: workspaceCredentialKeys.members(variables.credentialId),
        }),
        queryClient.invalidateQueries({
          queryKey: workspaceCredentialKeys.detail(variables.credentialId),
        }),
        // List rows carry the viewer's own role and status, which a member change can rewrite.
        queryClient.invalidateQueries({ queryKey: workspaceCredentialKeys.lists() }),
        invalidateSelectorQueries(queryClient),
      ]),
  })
}

/**
 * Revokes the viewer's own membership of a credential. The caller navigates
 * away from a credential the viewer can no longer read, so the affected caches
 * are only marked stale — refetching them while the detail page is still
 * mounted would flash "not found" — and whatever mounts next refetches them.
 */
export function useLeaveCredential() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (credentialId: string) =>
      requestJson(leaveCredentialMembershipContract, { query: { credentialId } }),
    onSuccess: (_data, credentialId) => {
      const staleKeys: QueryKey[] = [
        workspaceCredentialKeys.lists(),
        workspaceCredentialKeys.detail(credentialId),
        OAUTH_CREDENTIALS_KEY,
        environmentKeys.all,
      ]
      for (const queryKey of staleKeys) {
        queryClient.invalidateQueries({ queryKey, refetchType: 'none' })
      }
      invalidateSelectorQueries(queryClient)
    },
  })
}

/**
 * The trail is written by every run that resolves the secret, so it goes stale quickly. A
 * short window keeps "last used" meaningful without refetching on every panel interaction.
 */
const SECRET_USAGE_STALE_TIME = 30 * 1000

interface SecretUsageParams {
  workspaceId?: string
  name?: string
  scope?: SecretUsageScope
}

/** Reads one secret's usage trail. Only credential admins are authorized server-side. */
export function useSecretUsage({ workspaceId, name, scope }: SecretUsageParams, enabled = true) {
  return useQuery({
    queryKey: workspaceCredentialKeys.usage(workspaceId, name, scope),
    queryFn: ({ signal }) =>
      requestJson(getSecretUsageContract, {
        query: {
          workspaceId: workspaceId as string,
          name: name as string,
          scope: scope as SecretUsageScope,
        },
        signal,
      }),
    enabled: Boolean(workspaceId && name && scope) && enabled,
    staleTime: SECRET_USAGE_STALE_TIME,
  })
}

/**
 * Always stale: the list mirrors the canvas, and the reader has usually just come from editing
 * it — deleting the block a row pointed at, then returning here to see it gone. A stale window
 * served the old list for its whole length, and no invalidation can cover a workflow someone
 * else changed. Cached data still shows while the scan refreshes, so a tab switch costs one
 * bounded, prefiltered query rather than a blank panel.
 */
const SECRET_REFERENCES_STALE_TIME = 0

interface SecretReferencesParams {
  workspaceId?: string
  name?: string
}

/**
 * Reads where one secret is wired in. Takes no scope: a reference names a key, not a scope, and
 * the server authorizes against what the name resolves to. Only credential admins of a workspace
 * secret — or the owner of a personal one — are authorized server-side.
 *
 * Refetches on window focus even on the web, where the app default leaves it off: the edit that
 * moves a reference happens on a canvas, often in another tab, and this panel has no other
 * signal for it. `'always'`, not `true`: `true` refetches only a STALE query, which would tie
 * this guarantee to `SECRET_REFERENCES_STALE_TIME` staying exactly 0.
 */
export function useSecretReferences({ workspaceId, name }: SecretReferencesParams, enabled = true) {
  return useQuery({
    queryKey: workspaceCredentialKeys.references(workspaceId, name),
    queryFn: ({ signal }) =>
      requestJson(getSecretReferencesContract, {
        query: { workspaceId: workspaceId as string, name: name as string },
        signal,
      }),
    enabled: Boolean(workspaceId && name) && enabled,
    staleTime: SECRET_REFERENCES_STALE_TIME,
    refetchOnWindowFocus: 'always',
  })
}
