'use client'

import { DetailsPage } from '@/components/details-header/details-header'

interface IntegrationBlockDetailFallbackProps {
  workspaceId: string
}

/**
 * Suspense fallback for the integration detail page: Back, shown while {@link IntegrationBlockDetail}
 * hydrates.
 *
 * This MUST be a client component: Back's `ArrowLeft` icon is a function, and functions cannot
 * cross the server→client boundary as props, so rendering it from the server `page.tsx` throws.
 */
export function IntegrationBlockDetailFallback({
  workspaceId,
}: IntegrationBlockDetailFallbackProps) {
  return <DetailsPage backHref={`/workspace/${workspaceId}/integrations`} />
}
