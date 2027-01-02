'use client'

import { useParams } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'

/**
 * The integration detail page's Back while the route loads, so the segment does not inherit the
 * Integrations list chrome; `page.tsx` also renders it while the page's URL state suspends.
 */
export default function IntegrationBlockLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  return <DetailsPage backHref={`/workspace/${workspaceId}/integrations`} />
}
