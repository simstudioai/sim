'use client'

import { FolderPlus, Plus, Upload } from '@sim/emcn'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import {
  FILE_COLUMNS,
  FILES_SEARCH_PLACEHOLDER,
} from '@/app/workspace/[workspaceId]/files/file-columns'

const ACTIONS: ChromeActionSpec[] = [
  { label: 'Upload', icon: Upload },
  { label: 'New folder', icon: FolderPlus },
  { label: 'New file', icon: Plus },
]

export default function FilesLoading() {
  return (
    <ResourceChromeFallback
      title='Files'
      columns={FILE_COLUMNS}
      actions={ACTIONS}
      searchPlaceholder={FILES_SEARCH_PLACEHOLDER}
      hasSort
      hasFilter
    />
  )
}
