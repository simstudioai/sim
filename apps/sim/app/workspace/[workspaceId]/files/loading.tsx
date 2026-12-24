'use client'

import { File as FilesIcon, FolderPlus, Plus, Upload } from '@sim/emcn'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import { FILE_COLUMNS } from '@/app/workspace/[workspaceId]/files/file-columns'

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
      columns={FILE_COLUMNS}
      actions={ACTIONS}
      searchPlaceholder='Search files…'
      hasSort
      hasFilter
    />
  )
}
