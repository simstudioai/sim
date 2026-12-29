'use client'

import { useParams } from 'next/navigation'
import { IntegrationBlockDetailFallback } from '@/app/workspace/[workspaceId]/integrations/[block]/integration-block-detail-fallback'

/**
 * The integration detail page's Back while the route loads, so the segment does not inherit the
 * Integrations list chrome; `page.tsx` also renders it while the page's URL state suspends.
 */
export default function IntegrationBlockLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  return <IntegrationBlockDetailFallback workspaceId={workspaceId} />
}
