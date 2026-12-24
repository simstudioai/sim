'use client'

import { Database, FolderPlus, Plus } from '@sim/emcn/icons'
import { FOLDERED_RESOURCE_HEADERS } from '@/app/workspace/[workspaceId]/components/folders/foldered-resources'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import { KNOWLEDGE_BASE_COLUMNS } from '@/app/workspace/[workspaceId]/knowledge/knowledge-base-columns'

const KNOWLEDGE_HEADER = FOLDERED_RESOURCE_HEADERS.knowledge_base

const ACTIONS: ChromeActionSpec[] = [
  { label: 'New folder', icon: FolderPlus },
  { label: 'New knowledge base', icon: Plus },
]

export default function KnowledgeLoading() {
  return (
    <ResourceChromeFallback
      icon={Database}
      title={KNOWLEDGE_HEADER.rootLabel}
      columns={KNOWLEDGE_BASE_COLUMNS}
      actions={ACTIONS}
      searchPlaceholder='Search knowledge bases…'
      hasSort
      hasFilter
    />
  )
}
