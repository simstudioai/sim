'use client'

import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import {
  type BreadcrumbItem,
  PENDING_CRUMB_LABEL,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'

const BREADCRUMBS: BreadcrumbItem[] = [{ label: 'Tests' }, { label: PENDING_CRUMB_LABEL }]

export default function TestLoading() {
  return <ResourceChromeFallback breadcrumbs={BREADCRUMBS} loadingLabel='Loading test…' />
}
