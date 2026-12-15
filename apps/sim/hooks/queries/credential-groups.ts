'use client'

import { useMutation, useQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import { startOrganizationSlackConfigurationContract } from '@/lib/api/contracts/organization-accounts'
import type { ContractBodyInput } from '@/lib/api/contracts/types'
import {
  credentialGroupKeys,
  fetchWorkspaceAccounts,
  WORKSPACE_ACCOUNTS_STALE_TIME,
} from '@/hooks/queries/utils/credential-group-queries'

type StartOrganizationSlackConfigurationBody = ContractBodyInput<
  typeof startOrganizationSlackConfigurationContract
>

export function useWorkspaceAccounts(workspaceId?: string) {
  return useQuery({
    queryKey: credentialGroupKeys.workspace(workspaceId),
    queryFn: async ({ signal }) => {
      if (!workspaceId) throw new Error('Workspace ID is required')
      return fetchWorkspaceAccounts(workspaceId, signal)
    },
    enabled: Boolean(workspaceId),
    staleTime: WORKSPACE_ACCOUNTS_STALE_TIME,
  })
}

/** Starts an organization's Slack managed-users authorization for its credential group. */
export function useStartSlackCredentialGroupConfiguration() {
  return useMutation({
    mutationFn: ({
      organizationId,
      credentialGroupId,
      body,
    }: {
      organizationId: string
      credentialGroupId: string
      body: StartOrganizationSlackConfigurationBody
    }) =>
      requestJson(startOrganizationSlackConfigurationContract, {
        params: { id: organizationId, groupId: credentialGroupId },
        body,
      }),
  })
}
