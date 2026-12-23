'use client'

import { FileText, Plus } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { FOLDERED_RESOURCE_HEADERS } from '@/app/workspace/[workspaceId]/components/folders/foldered-resources'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import type { BreadcrumbItem } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'

const KNOWLEDGE_HEADER = FOLDERED_RESOURCE_HEADERS.knowledge_base

const COLUMNS = [
  { id: 'content', header: 'Content' },
  { id: 'index', header: 'Index', widthMultiplier: 0.6, dropOrder: 1 },
  { id: 'tokens', header: 'Tokens', widthMultiplier: 0.6, dropOrder: 2 },
  { id: 'status', header: 'Status', widthMultiplier: 0.75 },
]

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
      columns={COLUMNS}
      actions={ACTIONS}
      searchPlaceholder='Search chunks…'
      hasSort
      hasFilter
    />
  )
}
