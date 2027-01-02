import { LoadingStatus } from '@/components/ui'

export function OAuthConsentLoading() {
  return <LoadingStatus>Loading authorization request…</LoadingStatus>
}

export default function OAuthConsentRouteLoading() {
  return <OAuthConsentLoading />
}
