'use client'

import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'

export default function DocumentReviewLoading() {
  return (
    <ResourceChromeFallback title='Unused documents' loadingLabel='Loading unused documents…' />
  )
}
