'use client'

import { PlayOutline } from '@sim/emcn/icons'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import { TEST_COLUMNS, TESTS_SEARCH_PLACEHOLDER } from '@/app/workspace/[workspaceId]/tests/columns'

export default function TestsLoading() {
  return (
    <ResourceChromeFallback
      title='Tests'
      columns={TEST_COLUMNS}
      actions={[{ label: 'Run all', icon: PlayOutline }]}
      searchPlaceholder={TESTS_SEARCH_PLACEHOLDER}
      hasSort
    />
  )
}
