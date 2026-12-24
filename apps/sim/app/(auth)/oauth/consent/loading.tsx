import { LoadingStatus } from '@/components/ui/loading-status'

/** The one loading line every sign-in frame page shows, as the invite and unsubscribe pages do. */
export function OAuthConsentLoading() {
  return <LoadingStatus>Loading the authorization request…</LoadingStatus>
}

export default function OAuthConsentRouteLoading() {
  return <OAuthConsentLoading />
}
