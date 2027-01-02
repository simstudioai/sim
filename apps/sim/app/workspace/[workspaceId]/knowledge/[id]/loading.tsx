'use client'

import { Download, Plus, Upload } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { SettingsActionChip } from '@/components/settings/settings-header'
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
  DOCUMENT_COLUMNS,
  DOCUMENTS_SEARCH_PLACEHOLDER,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/document-columns'

const KNOWLEDGE_HEADER = FOLDERED_RESOURCE_HEADERS.knowledge_base

const ACTIONS: ChromeActionSpec[] = [
  { label: 'Add source', icon: Plus, disabled: true },
  { label: 'Upload documents', icon: Upload, disabled: true },
]

const PENDING_EXPORT_CHIP = (
  <SettingsActionChip
    action={{ label: 'Export', icon: Download, onSelect: noop, disabled: true }}
    mobileIconOnly
  />
)

const BREADCRUMBS: BreadcrumbItem[] = [
  { label: KNOWLEDGE_HEADER.rootLabel, onClick: noop },
  { label: PENDING_CRUMB_LABEL },
]

/**
 * Paints the bar `base.tsx` draws while its record loads: Export, Add source and Upload
 * documents disabled (the capability reads that may hide them stay out of this chunk).
 */
export default function KnowledgeBaseLoading() {
  return (
    <ResourceChromeFallback
      breadcrumbs={BREADCRUMBS}
      columns={DOCUMENT_COLUMNS}
      actions={ACTIONS}
      searchPlaceholder={DOCUMENTS_SEARCH_PLACEHOLDER}
      hasSort
      hasFilter
      optionsTrailing={PENDING_EXPORT_CHIP}
    />
  )
}
