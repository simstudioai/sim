'use client'

import { Plus, Upload } from '@sim/emcn'
import { FolderPlus, Table as TableIcon } from '@sim/emcn/icons'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'

const COLUMNS = [
  { id: 'name', header: 'Name' },
  { id: 'columns', header: 'Columns', dropOrder: 3 },
  { id: 'rows', header: 'Rows', dropOrder: 5 },
  { id: 'created', header: 'Created', dropOrder: 1 },
  { id: 'owner', header: 'Owner', dropOrder: 2 },
  { id: 'updated', header: 'Last updated', dropOrder: 6 },
]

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
      columns={COLUMNS}
      actions={ACTIONS}
      searchPlaceholder='Search tables…'
      hasSort
      hasFilter
    />
  )
}
