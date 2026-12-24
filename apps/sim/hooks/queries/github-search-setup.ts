'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  cancelGitHubSearchSetupContract,
  type GitHubSearchSetupScope,
  readGitHubSearchSetupContract,
  type SelectGitHubSearchSetupBody,
  selectGitHubSearchSetupContract,
  type StartGitHubSearchSetupBody,
  startGitHubSearchSetupContract,
} from '@/lib/api/contracts/knowledge/github-setup'
import { connectDesktopSource } from '@/lib/desktop/source-connect'
import { fetchOAuthCredentials, oauthCredentialKeys } from '@/hooks/queries/oauth/credentials'
import { organizationAccountsKeys } from '@/hooks/queries/utils/organization-accounts-keys'

export function isGitHubSetupTerminalError(error: unknown): boolean {
  return (
    isApiClientError(error) &&
    error.status >= 400 &&
    error.status < 500 &&
    ![408, 429].includes(error.status)
  )
}

const githubSearchSetupKeys = {
  all: ['github-search-setup'] as const,
  details: () => [...githubSearchSetupKeys.all, 'detail'] as const,
  detail: (scope?: GitHubSearchSetupScope) =>
    [
      ...githubSearchSetupKeys.details(),
      scope?.organizationId ?? '',
      scope?.setupId ?? '',
    ] as const,
}

export function useGitHubSearchSetup(scope?: GitHubSearchSetupScope) {
  return useQuery({
    queryKey: githubSearchSetupKeys.detail(scope),
    queryFn: async ({ signal }) => {
      if (!scope) throw new Error('GitHub connection attempt is required')
      return (await requestJson(readGitHubSearchSetupContract, { query: scope, signal })).data
    },
    enabled: Boolean(scope),
    staleTime: 0,
    gcTime: 5 * 60_000,
    retry: (failures, error) => !isGitHubSetupTerminalError(error) && failures < 2,
    // rq-lint-allow: a setup attempt expires after GITHUB_SETUP_TTL_MS
    refetchInterval: (query) =>
      scope &&
      !isGitHubSetupTerminalError(query.state.error) &&
      (!query.state.data || ['pending', 'choosing'].includes(query.state.data.status))
        ? query.state.error
          ? 5000
          : 1500
        : false,
  })
}

export function useStartGitHubSearchSetup() {
  return useMutation({
    mutationFn: (body: StartGitHubSearchSetupBody) =>
      requestJson(startGitHubSearchSetupContract, { body }),
  })
}

export function useCancelGitHubSearchSetup() {
  return useMutation({
    mutationFn: (body: GitHubSearchSetupScope) =>
      requestJson(cancelGitHubSearchSetupContract, { body }),
  })
}

export function useSelectGitHubSearchSetup() {
  return useMutation({
    mutationFn: (body: SelectGitHubSearchSetupBody) =>
      requestJson(selectGitHubSearchSetupContract, { body }),
  })
}

/**
 * Connects GitHub through the desktop app's own sign-in window, then confirms the organization
 * can see the credential it made before handing back its id.
 */
export function useConnectDesktopGitHubSetup() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({
      body,
      signal,
    }: {
      body: StartGitHubSearchSetupBody
      signal: AbortSignal
    }) => {
      const result = await connectDesktopSource({ kind: 'github-setup', body }, signal)
      const credentials = await fetchOAuthCredentials(
        { providerId: 'github-repositories', organizationId: body.organizationId },
        signal
      )
      signal.throwIfAborted()
      if (
        !result.credentialId ||
        !credentials.some((credential) => credential.id === result.credentialId)
      )
        throw new Error('GitHub is not available for this source. Try connecting again.')
      await Promise.all([
        client.invalidateQueries({ queryKey: oauthCredentialKeys.lists() }),
        client.invalidateQueries({
          queryKey: organizationAccountsKeys.detail(body.organizationId),
        }),
      ])
      signal.throwIfAborted()
      return result.credentialId
    },
  })
}
