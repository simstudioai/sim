'use client'

import { Database, Plus, Upload } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { FOLDERED_RESOURCE_HEADERS } from '@/app/workspace/[workspaceId]/components/folders/foldered-resources'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import type { BreadcrumbItem } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import { DOCUMENT_COLUMNS } from '@/app/workspace/[workspaceId]/knowledge/[id]/document-columns'

const KNOWLEDGE_HEADER = FOLDERED_RESOURCE_HEADERS.knowledge_base

const ACTIONS: ChromeActionSpec[] = [
  { label: 'Add source', icon: Plus },
  { label: 'Upload documents', icon: Upload },
]

const BREADCRUMBS: BreadcrumbItem[] = [
  { label: KNOWLEDGE_HEADER.rootLabel, icon: KNOWLEDGE_HEADER.rootIcon, onClick: noop },
  { label: '…' },
]

export default function KnowledgeBaseLoading() {
  return (
    <ResourceChromeFallback
      icon={Database}
      breadcrumbs={BREADCRUMBS}
      columns={DOCUMENT_COLUMNS}
      actions={ACTIONS}
      searchPlaceholder='Search documents…'
      hasSort
      hasFilter
    />
  )
}
