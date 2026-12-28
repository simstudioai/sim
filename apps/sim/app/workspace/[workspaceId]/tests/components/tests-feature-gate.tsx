'use client'

import type { ReactNode } from 'react'
import { EmptyState } from '@/components/empty-state/empty-state'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'

interface TestsFeatureGateProps {
  children: ReactNode
}

export function TestsFeatureGate({ children }: TestsFeatureGateProps) {
  const enabled = useFeatureFlag('workflow-tests')
  return enabled ? children : <EmptyState title="Tests aren't available" />
}
