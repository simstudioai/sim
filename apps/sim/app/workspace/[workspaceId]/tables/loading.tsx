'use client'

import { Plus, Upload } from '@sim/emcn'
import { FolderPlus, Table as TableIcon } from '@sim/emcn/icons'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import { TABLE_COLUMNS } from '@/app/workspace/[workspaceId]/tables/table-columns'

const ACTIONS: ChromeActionSpec[] = [
  { label: 'Import CSV', icon: Upload },
  { label: 'New folder', icon: FolderPlus },
  { label: 'New table', icon: Plus },
]

export default function TablesLoading() {
  return (
    <ResourceChromeFallback
      icon={TableIcon}
      title='Tables'
      columns={TABLE_COLUMNS}
      actions={ACTIONS}
      searchPlaceholder='Search tables…'
      hasSort
      hasFilter
    />
  )
}
