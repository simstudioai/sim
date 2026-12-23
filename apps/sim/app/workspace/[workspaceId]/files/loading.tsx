'use client'

import { File as FilesIcon, FolderPlus, Plus, Upload } from '@sim/emcn'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'

const COLUMNS = [
  { id: 'name', header: 'Name', widthMultiplier: 1.15 },
  { id: 'size', header: 'Size', widthMultiplier: 0.85, dropOrder: 5 },
  { id: 'type', header: 'Type', widthMultiplier: 1.0, dropOrder: 3 },
  { id: 'created', header: 'Created', dropOrder: 1 },
  { id: 'owner', header: 'Owner', dropOrder: 2 },
  { id: 'updated', header: 'Last updated', dropOrder: 6 },
]

const ACTIONS: ChromeActionSpec[] = [
  { label: 'Upload', icon: Upload },
  { label: 'New folder', icon: FolderPlus },
  { label: 'New file', icon: Plus },
]

export default function FilesLoading() {
  return (
    <ResourceChromeFallback
      icon={FilesIcon}
      title='Files'
      columns={COLUMNS}
      actions={ACTIONS}
      searchPlaceholder='Search files…'
      hasSort
      hasFilter
    />
  )
}
