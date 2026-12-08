import { useQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  getSubscriptionOfferContract,
  listPendingSubscriptionOffersContract,
} from '@/lib/api/contracts/subscription-offers'

const SUBSCRIPTION_OFFER_STALE_TIME = 30 * 1000

export const subscriptionOfferKeys = {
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
    staleTime: 5 * 60 * 1000,
    retry: false,
  })
}
