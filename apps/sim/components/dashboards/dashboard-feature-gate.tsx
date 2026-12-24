'use client'

import type { ReactNode } from 'react'
import { EmptyState } from '@/components/empty-state/empty-state'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'

interface DashboardFeatureGateProps {
  children: ReactNode
}

export function DashboardFeatureGate({ children }: DashboardFeatureGateProps) {
  const enabled = useFeatureFlag('dashboards')
  return enabled ? children : <EmptyState title='Dashboards are not enabled' />
}
