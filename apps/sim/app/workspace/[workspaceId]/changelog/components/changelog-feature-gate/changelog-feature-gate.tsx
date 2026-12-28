'use client'

import type { ReactNode } from 'react'
import { EmptyState } from '@/components/empty-state/empty-state'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'

interface ChangelogFeatureGateProps {
  children: ReactNode
}

export function ChangelogFeatureGate({ children }: ChangelogFeatureGateProps) {
  const enabled = useFeatureFlag('changelog')
  if (enabled) return children
  return (
    <Resource>
      <Resource.Header title='Changelog' />
      <EmptyState inset='page' title="Changelog isn't available" />
    </Resource>
  )
}
