import { LoadingStatus } from '@/components/ui'

export function OAuthConsentLoading() {
  return <LoadingStatus>Loading the authorization request…</LoadingStatus>
}

export default function OAuthConsentRouteLoading() {
  return <OAuthConsentLoading />
}
