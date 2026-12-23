'use client'

import { Database } from '@sim/emcn/icons'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'

export default function DocumentReviewLoading() {
  return (
    <ResourceChromeFallback
      icon={Database}
      title='Unused documents'
      loadingLabel='Loading unused documents…'
    />
  )
}
