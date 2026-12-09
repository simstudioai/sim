import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  acceptSubscriptionOfferContract,
  getSubscriptionOfferContract,
  listPendingSubscriptionOffersContract,
} from '@/lib/api/contracts/subscription-offers'
import { organizationKeys } from '@/hooks/queries/utils/organization-keys'
import { subscriptionKeys } from '@/hooks/queries/utils/subscription-keys'
import { workspaceKeys } from '@/hooks/queries/workspace'

const SUBSCRIPTION_OFFER_STALE_TIME = 30 * 1000
/** Offers change rarely and claiming one drops this read, so the banner reads it about hourly. */
const PENDING_SUBSCRIPTION_OFFERS_STALE_TIME = 60 * 60 * 1000

const subscriptionOfferKeys = {
  all: ['subscription-offers'] as const,
  pending: (viewerId: string) => [...subscriptionOfferKeys.all, 'pending', viewerId] as const,
  details: () => [...subscriptionOfferKeys.all, 'detail'] as const,
  detail: (offerId: string, token: string | null, viewerId: string | null) =>
    [...subscriptionOfferKeys.details(), offerId, token ?? '', viewerId ?? ''] as const,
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
