'use client'

import type { ReactNode } from 'react'
import { EmptyState } from '@/components/empty-state/empty-state'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'

interface TestsFeatureGateProps {
  /** The page title when the gate is a whole page, so its notice sits under the page header. */
  pageTitle?: string
  children: ReactNode
}

export function TestsFeatureGate({ pageTitle, children }: TestsFeatureGateProps) {
  const enabled = useFeatureFlag('workflow-tests')
  if (enabled) return children
  if (!pageTitle) return <EmptyState title='This test is unavailable' />
  return (
    <Resource>
      <Resource.Header title={pageTitle} />
      <EmptyState inset='page' title='This page is unavailable' />
    </Resource>
  )
}
