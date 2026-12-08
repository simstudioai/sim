import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  continueSponsorshipContract,
  getOrganizationSponsorshipContract,
  type OrganizationSponsorship,
  startSponsorshipContinuationContract,
  withdrawSponsorshipContinuationContract,
} from '@/lib/api/contracts/sponsorship'
import { organizationKeys } from '@/hooks/queries/utils/organization-keys'

const ORGANIZATION_SPONSORSHIP_STALE_TIME = 60 * 1000

async function fetchOrganizationSponsorship(
  organizationId: string,
  signal?: AbortSignal
): Promise<OrganizationSponsorship | null> {
  const response = await requestJson(getOrganizationSponsorshipContract, {
    query: { organizationId },
    signal,
  })
  return response.data.sponsorship
}

/** The organization's sponsorship, its end date and how it continues; null when it has none. */
export function useOrganizationSponsorship(organizationId: string, options: { enabled: boolean }) {
  return useQuery({
    queryKey: organizationKeys.sponsorship(organizationId),
    queryFn: ({ signal }) => fetchOrganizationSponsorship(organizationId, signal),
    enabled: !!organizationId && options.enabled,
    staleTime: ORGANIZATION_SPONSORSHIP_STALE_TIME,
  })
}

/** Opens Stripe's page that saves the card the sponsorship continues on. */
export function useStartSponsorshipContinuation() {
  return useMutation({
    mutationFn: (body: { organizationId: string; returnUrl: string }) =>
      requestJson(startSponsorshipContinuationContract, { body }),
  })
}

function useSponsorshipWrite<B extends { organizationId: string }>(
  write: (body: B) => Promise<{ data: { sponsorship: OrganizationSponsorship | null } }>
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: write,
    onSuccess: (response, body) => {
      queryClient.setQueryData(
        organizationKeys.sponsorship(body.organizationId),
        response.data.sponsorship
      )
    },
    onSettled: (_data, _error, body) =>
      queryClient.invalidateQueries({ queryKey: organizationKeys.billing(body.organizationId) }),
  })
}

/** Continues the sponsorship on paid from its end date, on the card just saved. */
export function useContinueSponsorship() {
  return useSponsorshipWrite((body: { organizationId: string; setupSessionId: string }) =>
    requestJson(continueSponsorshipContract, { body })
  )
}

/** Withdraws the choice to continue on paid. */
export function useWithdrawSponsorshipContinuation() {
  return useSponsorshipWrite((body: { organizationId: string }) =>
    requestJson(withdrawSponsorshipContinuationContract, { body })
  )
}
