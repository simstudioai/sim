'use client'

import { Plus } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { FOLDERED_RESOURCE_HEADERS } from '@/app/workspace/[workspaceId]/components/folders/foldered-resources'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import {
  type BreadcrumbItem,
  PENDING_CRUMB_LABEL,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import {
  CHUNK_COLUMNS,
  CHUNKS_SEARCH_PLACEHOLDER,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/chunk-columns'

const KNOWLEDGE_HEADER = FOLDERED_RESOURCE_HEADERS.knowledge_base

const ACTIONS: ChromeActionSpec[] = [{ label: 'New chunk', icon: Plus, disabled: true }]

const BREADCRUMBS: BreadcrumbItem[] = [
  { label: KNOWLEDGE_HEADER.rootLabel, onClick: noop },
  { label: PENDING_CRUMB_LABEL },
  { label: PENDING_CRUMB_LABEL },
]

export default function DocumentLoading() {
  return (
    <ResourceChromeFallback
      breadcrumbs={BREADCRUMBS}
      columns={CHUNK_COLUMNS}
      actions={ACTIONS}
      searchPlaceholder={CHUNKS_SEARCH_PLACEHOLDER}
      hasSort
      hasFilter
    />
  )
}
