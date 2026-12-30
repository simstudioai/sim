'use client'

import { useMutation, useQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import type { StartSlackCredentialGroupConfigurationBody } from '@/lib/api/contracts/credential-groups'
import { startOrganizationSlackConfigurationContract } from '@/lib/api/contracts/organization-accounts'
import {
  credentialGroupKeys,
  fetchWorkspaceAccounts,
  WORKSPACE_ACCOUNTS_STALE_TIME,
} from '@/hooks/queries/utils/credential-group-queries'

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

/** Starts the organization Slack app authorization for a credential group's member accounts. */
export function useStartSlackCredentialGroupConfiguration() {
  return useMutation({
    mutationFn: async ({
      organizationId,
      credentialGroupId,
      body,
    }: {
      organizationId: string
      credentialGroupId: string
      body: StartSlackCredentialGroupConfigurationBody
    }) =>
      requestJson(startOrganizationSlackConfigurationContract, {
        params: { id: organizationId, groupId: credentialGroupId },
        body: {
          appId: body.appId,
          teamId: body.teamId,
          requiredScopes: body.requiredScopes,
        },
      }),
  })
}
