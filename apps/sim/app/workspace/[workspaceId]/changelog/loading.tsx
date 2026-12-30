'use client'

import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'

export default function ChangelogLoading() {
  return <ResourceChromeFallback title='Changelog' loadingLabel='Loading changelog…' />
}
