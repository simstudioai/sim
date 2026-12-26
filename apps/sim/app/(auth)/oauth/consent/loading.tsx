import { LoadingStatus } from '@/components/ui/loading-status'

export function OAuthConsentLoading() {
  return <LoadingStatus>Loading the authorization request…</LoadingStatus>
}

export default function OAuthConsentRouteLoading() {
  return <OAuthConsentLoading />
}
