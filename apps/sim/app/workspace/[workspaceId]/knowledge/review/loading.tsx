'use client'

import { noop } from '@sim/utils/helpers'
import { FOLDERED_RESOURCE_HEADERS } from '@/app/workspace/[workspaceId]/components/folders/foldered-resources'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'

export default function DocumentReviewLoading() {
  return (
    <ResourceChromeFallback
      breadcrumbs={[
        { label: FOLDERED_RESOURCE_HEADERS.knowledge_base.rootLabel, onClick: noop },
        { label: 'Unused documents' },
      ]}
      loadingLabel='Loading unused documents…'
    />
  )
}
