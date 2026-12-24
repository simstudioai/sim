'use client'

import { createLogger } from '@sim/logger'
import { useParams } from 'next/navigation'
import { DesktopTitleBarLane } from '@/app/_shell/desktop-title-bar'
import { useWorkspaceFileRecord } from '@/hooks/queries/workspace-files'

const logger = createLogger('FileViewer')

export function FileViewer() {
  const params = useParams()
  const workspaceId = params?.workspaceId as string
  const fileId = params?.fileId as string

  const { data: file, isLoading } = useWorkspaceFileRecord(workspaceId, fileId)

  if (isLoading || !file) {
    return null
  }

  const serveUrl = `/api/files/serve/${encodeURIComponent(file.key)}?context=workspace&t=${file.size}`

  return (
    <div className='desktop-title-bar-page fixed inset-0 z-[var(--z-dropdown)] bg-[var(--bg)]'>
      <DesktopTitleBarLane />
      <iframe
        src={serveUrl}
        className='size-full border-0'
        title={file.name}
        onError={() => {
          logger.error(`Failed to load file: ${file.name}`)
        }}
      />
    </div>
  )
}
