'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import type { ContractBodyInput } from '@/lib/api/contracts'
import {
  createWorkspaceCredentialContract,
  prepareWorkloadIdentityContract,
  updateWorkspaceCredentialContract,
  type WorkspaceCredential,
  type WorkspaceCredentialType,
} from '@/lib/api/contracts/credentials'
import {
  type CreateOrganizationCredentialBody,
  createOrganizationCredentialContract,
  listOrganizationCredentialsContract,
  type OrganizationCredential,
  type UpdateOrganizationCredentialBody,
  updateOrganizationCredentialContract,
} from '@/lib/api/contracts/organization-credentials'
import { type ResourceOwner, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import type { WorkloadIdentityProvider } from '@/lib/credentials/workload-identity/audiences'
import {
  organizationCredentialKeys,
  workspaceCredentialKeys,
} from '@/hooks/queries/utils/credential-keys'
import { fetchWorkspaceCredentialList } from '@/hooks/queries/utils/fetch-workspace-credentials'
import { oauthCredentialKeys } from '@/hooks/queries/utils/oauth-credential-keys'
import { invalidateSelectorQueries } from '@/hooks/queries/utils/selector-keys'

const SCOPED_CREDENTIALS_STALE_TIME = 60_000

export function useScopedCredentials(
  input: ResourceOwner & { type?: WorkspaceCredentialType; providerId?: string; enabled?: boolean }
) {
  const { enabled = true } = input
  const scope = input.workspaceId || input.organizationId ? resourceScopeFromOwner(input) : null
  return useQuery<Array<WorkspaceCredential | OrganizationCredential>>({
    queryKey:
      scope?.kind === 'organization'
        ? organizationCredentialKeys.list(scope.organizationId, input.type, input.providerId)
        : workspaceCredentialKeys.list(
            input.workspaceId ?? undefined,
            input.type,
            input.providerId
          ),
    queryFn: async ({ signal }) => {
      if (!scope) return []
      if (scope.kind === 'workspace')
        return fetchWorkspaceCredentialList(scope.workspaceId, signal, input.type, input.providerId)
      if (input.type && input.type !== 'oauth' && input.type !== 'service_account') return []
      return (
        await requestJson(listOrganizationCredentialsContract, {
          query: {
            organizationId: scope.organizationId,
            type: input.type,
            providerId: input.providerId,
          },
          signal,
        })
      ).credentials
    },
    enabled: Boolean(scope) && enabled,
    staleTime: SCOPED_CREDENTIALS_STALE_TIME,
  })
}

function useReconcileCredentials() {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: workspaceCredentialKeys.lists() }),
      queryClient.invalidateQueries({ queryKey: organizationCredentialKeys.lists() }),
      queryClient.invalidateQueries({ queryKey: oauthCredentialKeys.lists() }),
      invalidateSelectorQueries(queryClient),
    ])
}
export function useCreateScopedCredential() {
  const reconcile = useReconcileCredentials()
  return useMutation({
    mutationFn: async (
      body:
        | ContractBodyInput<typeof createWorkspaceCredentialContract>
        | CreateOrganizationCredentialBody
    ) =>
      'organizationId' in body
        ? requestJson(createOrganizationCredentialContract, { body })
        : requestJson(createWorkspaceCredentialContract, { body }),
    onSuccess: reconcile,
  })
}
export function useUpdateScopedCredential() {
  const reconcile = useReconcileCredentials()
  return useMutation({
    mutationFn: async (
      input: { credentialId: string } & (
        | (ContractBodyInput<typeof updateWorkspaceCredentialContract> & {
            workspaceId?: string
            organizationId?: never
          })
        | (UpdateOrganizationCredentialBody & { workspaceId?: never })
      )
    ) => {
      const { credentialId, workspaceId, ...body } = input
      if ('organizationId' in body && body.organizationId)
        return requestJson(updateOrganizationCredentialContract, {
          params: { id: credentialId },
          body: { ...body, organizationId: body.organizationId },
        })
      return requestJson(updateWorkspaceCredentialContract, {
        params: { id: credentialId },
        body,
        query: { workspaceId },
      })
    },
    onSuccess: reconcile,
  })
}

/**
 * Its own root, not under `workspaceCredentialKeys.all`: broad credential
 * invalidations would refetch an open setup and mint a new subject mid-copy.
 */
const workloadIdentityKeys = {
  all: ['workloadIdentitySetup'] as const,
  setup: (
    workspaceId: string | undefined,
    provider: string,
    sessionKey: string,
    newSubject: boolean
  ) =>
    [
      ...workloadIdentityKeys.all,
      workspaceId ?? 'none',
      provider,
      sessionKey,
      newSubject ? 'new' : 'held',
    ] as const,
}

/** A setup's subject is minted once per modal session and never refreshed. */
const WORKLOAD_IDENTITY_SETUP_STALE_TIME = Number.POSITIVE_INFINITY

interface UseWorkloadIdentitySetupProps {
  workspaceId?: string
  provider: WorkloadIdentityProvider
  /** One per modal session, so each open gets its own subject. */
  sessionKey: string
  enabled: boolean
  /** The credential being reconnected, if any. */
  credentialId?: string
  /** Ask for a new subject instead of the one Sim is holding for this person. */
  newSubject?: boolean
}

/**
 * The trust setup for a new keyless credential: the issuer to register and the
 * signed subject it must trust. Sim holds an unsaved subject for its person, so
 * reopening the dialog shows the same one; a `newSubject` fetch issues another.
 * The key carries the modal session, and the result never goes stale or
 * refetches while the person is copying it.
 */
export function useWorkloadIdentitySetup(input: UseWorkloadIdentitySetupProps) {
  return useQuery({
    queryKey: workloadIdentityKeys.setup(
      input.workspaceId,
      input.provider,
      input.sessionKey,
      Boolean(input.newSubject)
    ),
    queryFn: async ({ signal }) =>
      requestJson(prepareWorkloadIdentityContract, {
        body: {
          workspaceId: input.workspaceId ?? '',
          provider: input.provider,
          ...(input.credentialId ? { credentialId: input.credentialId } : {}),
          ...(input.newSubject ? { newSubject: true } : {}),
        },
        signal,
      }),
    enabled: input.enabled && Boolean(input.workspaceId),
    staleTime: WORKLOAD_IDENTITY_SETUP_STALE_TIME,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
}
