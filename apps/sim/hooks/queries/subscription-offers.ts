import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  acceptSubscriptionOfferContract,
  getSubscriptionOfferContract,
  listPendingSubscriptionOffersContract,
} from '@/lib/api/contracts/subscription-offers'
import { listWorkspacesContract } from '@/lib/api/contracts/workspaces'
import { refreshSessionQuery } from '@/hooks/queries/session'
import { organizationKeys } from '@/hooks/queries/utils/organization-keys'
import { subscriptionKeys } from '@/hooks/queries/utils/subscription-keys'
import { workspaceKeys } from '@/hooks/queries/workspace'
import { workspaceHostKeys } from '@/hooks/queries/workspace-host'

const SUBSCRIPTION_OFFER_STALE_TIME = 30 * 1000
/** Offers change rarely and claiming one drops this read, so the banner reads it about hourly. */
const PENDING_SUBSCRIPTION_OFFERS_STALE_TIME = 60 * 60 * 1000
/** The claimed plan's setup runs in background steps a minute or so apart, so a few seconds is prompt. */
const CLAIMED_OFFER_SETUP_POLL_INTERVAL = 5 * 1000

const subscriptionOfferKeys = {
  all: ['subscription-offers'] as const,
  pending: (viewerId: string) => [...subscriptionOfferKeys.all, 'pending', viewerId] as const,
  details: () => [...subscriptionOfferKeys.all, 'detail'] as const,
  detail: (offerId: string, token: string | null, viewerId: string | null) =>
    [...subscriptionOfferKeys.details(), offerId, token ?? '', viewerId ?? ''] as const,
  setupWorkspace: (organizationId: string) =>
    [...subscriptionOfferKeys.all, 'setup-workspace', organizationId] as const,
}

export function useSubscriptionOfferDetails(
  offerId: string | undefined,
  token: string | null,
  viewerId: string | null,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: subscriptionOfferKeys.detail(offerId ?? '', token, viewerId),
    queryFn: ({ signal }) =>
      requestJson(getSubscriptionOfferContract, {
        params: { id: offerId as string },
        query: token ? { token } : {},
        signal,
      }),
    enabled: Boolean(offerId) && (options?.enabled ?? true),
    staleTime: SUBSCRIPTION_OFFER_STALE_TIME,
    retry: false,
  })
}

/** Open offers for the signed-in user's verified email, for the "offer waiting" banner. */
export function usePendingSubscriptionOffers(viewerId: string | null) {
  return useQuery({
    queryKey: subscriptionOfferKeys.pending(viewerId ?? ''),
    queryFn: ({ signal }) => requestJson(listPendingSubscriptionOffersContract, { signal }),
    enabled: Boolean(viewerId),
    staleTime: PENDING_SUBSCRIPTION_OFFERS_STALE_TIME,
    retry: false,
  })
}

/**
 * The id of the viewer's first workspace in `organizationId`, or null until one has moved there.
 * A claim commits the organization at once, but its subscription and workspace moves finish in
 * background steps afterwards, so this polls until a workspace has joined.
 */
export function useClaimedOfferWorkspace(organizationId: string | null) {
  return useQuery({
    queryKey: subscriptionOfferKeys.setupWorkspace(organizationId ?? ''),
    queryFn: async ({ signal }) => {
      const data = await requestJson(listWorkspacesContract, { query: { scope: 'active' }, signal })
      return data.workspaces.find((row) => row.organizationId === organizationId)?.id ?? null
    },
    enabled: Boolean(organizationId),
    refetchInterval: (query) => (query.state.data ? false : CLAIMED_OFFER_SETUP_POLL_INTERVAL),
    retry: false,
  })
}

/**
 * Refreshes what a finished claim changed for the viewer (session, plan, organization,
 * workspaces and their host context), as invitation acceptance does, so the workspace opens as
 * the organization's. A failed refresh only leaves that read to its next fetch.
 */
export async function refreshAfterOfferSetup(queryClient: QueryClient): Promise<void> {
  await Promise.allSettled([
    refreshSessionQuery(queryClient),
    queryClient.invalidateQueries({ queryKey: subscriptionKeys.all }),
    queryClient.invalidateQueries({ queryKey: organizationKeys.all }),
    queryClient.invalidateQueries({ queryKey: workspaceKeys.all }),
    queryClient.invalidateQueries({ queryKey: workspaceHostKeys.all }),
  ])
}

/**
 * Claims an offer. Success drops every cached offer read, so the banner stops advertising the
 * claimed offer and the claim page reads it as claimed.
 */
export function useAcceptSubscriptionOffer() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: { offerId: string; token: string | null; workspaceIds: string[] }) =>
      requestJson(acceptSubscriptionOfferContract, {
        params: { id: variables.offerId },
        body: { token: variables.token, workspaceIds: variables.workspaceIds },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: subscriptionOfferKeys.all })
      queryClient.invalidateQueries({ queryKey: organizationKeys.lists() })
      queryClient.invalidateQueries({ queryKey: subscriptionKeys.all })
      queryClient.invalidateQueries({ queryKey: workspaceKeys.all })
    },
  })
}
