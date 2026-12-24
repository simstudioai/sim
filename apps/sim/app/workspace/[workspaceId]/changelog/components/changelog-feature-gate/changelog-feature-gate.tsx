'use client'

import type { ReactNode } from 'react'
import { EmptyState } from '@/components/empty-state/empty-state'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'

interface ChangelogFeatureGateProps {
  children: ReactNode
}

export function ChangelogFeatureGate({ children }: ChangelogFeatureGateProps) {
  const enabled = useFeatureFlag('changelog')
  return enabled ? children : <EmptyState title='Changelog is not enabled' />
}
