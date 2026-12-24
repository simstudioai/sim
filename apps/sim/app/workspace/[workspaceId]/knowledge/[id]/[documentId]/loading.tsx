'use client'

import { FileText, Plus } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { FOLDERED_RESOURCE_HEADERS } from '@/app/workspace/[workspaceId]/components/folders/foldered-resources'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import type { BreadcrumbItem } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import { CHUNK_COLUMNS } from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/chunk-columns'

const KNOWLEDGE_HEADER = FOLDERED_RESOURCE_HEADERS.knowledge_base

const ACTIONS: ChromeActionSpec[] = [{ label: 'New chunk', icon: Plus }]

const BREADCRUMBS: BreadcrumbItem[] = [
  { label: KNOWLEDGE_HEADER.rootLabel, icon: KNOWLEDGE_HEADER.rootIcon, onClick: noop },
  { label: '…' },
  { label: '…' },
]

export default function DocumentLoading() {
  return (
    <ResourceChromeFallback
      icon={FileText}
      breadcrumbs={BREADCRUMBS}
      columns={CHUNK_COLUMNS}
      actions={ACTIONS}
      searchPlaceholder='Search chunks…'
      hasSort
      hasFilter
    />
  )
}
