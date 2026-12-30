'use client'

import { useParams } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'
import { LoadingStatus } from '@/components/ui'

/**
 * Paints what `connected-credential-detail.tsx` shows while its account loads (Back to
 * Integrations over the loading status), so the segment does not inherit the Integrations list
 * chrome.
 */
export default function ConnectedCredentialLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  return (
    <DetailsPage backHref={`/workspace/${workspaceId}/integrations`}>
      <LoadingStatus>Loading account…</LoadingStatus>
    </DetailsPage>
  )
}
