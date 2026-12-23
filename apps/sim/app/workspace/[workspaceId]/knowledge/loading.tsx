'use client'

import { Database, FolderPlus, Plus } from '@sim/emcn/icons'
import { FOLDERED_RESOURCE_HEADERS } from '@/app/workspace/[workspaceId]/components/folders/foldered-resources'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'

const KNOWLEDGE_HEADER = FOLDERED_RESOURCE_HEADERS.knowledge_base

const COLUMNS = [
  { id: 'name', header: 'Name' },
  { id: 'documents', header: 'Documents', dropOrder: 6 },
  { id: 'tokens', header: 'Tokens', dropOrder: 3 },
  { id: 'connectors', header: 'Connectors', dropOrder: 5 },
  { id: 'created', header: 'Created', dropOrder: 1 },
  { id: 'owner', header: 'Owner', dropOrder: 2 },
  { id: 'updated', header: 'Last updated', dropOrder: 7 },
]

const ACTIONS: ChromeActionSpec[] = [
  { label: 'New folder', icon: FolderPlus },
  { label: 'New knowledge base', icon: Plus },
]

export default function KnowledgeLoading() {
  return (
    <ResourceChromeFallback
      icon={Database}
      title={KNOWLEDGE_HEADER.rootLabel}
      columns={COLUMNS}
      actions={ACTIONS}
      searchPlaceholder='Search knowledge bases…'
      hasSort
      hasFilter
    />
  )
}
