'use client'

import { Button } from '@sim/emcn'
import { Download } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { useRouter } from 'next/navigation'
import { contractUrl } from '@/lib/api/client/request'
import { downloadWorkflowRunFileContract } from '@/lib/api/contracts/workflows'
import { isSafeHttpUrl } from '@/lib/core/utils/urls'
import { isUserFileWithMetadata } from '@/lib/core/utils/user-file'
import { extractWorkspaceIdFromExecutionKey, getViewerUrl } from '@/lib/uploads/utils/file'
import { isRunOutputFileKey } from '@/lib/workflows/executor/run-file-scope'

const logger = createLogger('FileCards')

interface FileData {
  id?: string
  name: string
  size: number
  type: string
  key: string
  url: string
  storageProvider?: 's3' | 'blob' | 'gcs' | 'local'
  bucketName?: string
  /** Workspace file version these bytes came from; absent on runs recorded before versioning. */
  version?: number
}

/** The finished run whose files these are. */
interface FileRun {
  workflowId: string
  executionId: string
}

interface FileCardsProps {
  files: FileData[]
  isExecutionFile?: boolean
  run?: FileRun
  workspaceId?: string
}

interface FileCardProps {
  file: FileData
  isExecutionFile?: boolean
  run?: FileRun
  workspaceId?: string
}

function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${Number.parseFloat((bytes / k ** i).toFixed(1))} ${sizes[i]}`
}

function FileCard({ file, isExecutionFile = false, run, workspaceId }: FileCardProps) {
  const router = useRouter()

  const handleDownload = () => {
    try {
      logger.info(`Initiating download for file: ${file.name}`)

      if (file.key.startsWith('url/')) {
        /** The URL comes from the run's input, so anyone who can trigger the run chose it. */
        if (!file.url || !isSafeHttpUrl(file.url)) {
          throw new Error('URL-type files need an http(s) URL')
        }
        window.open(file.url, '_blank', 'noopener,noreferrer')
        return
      }

      if (
        run &&
        file.id &&
        isUserFileWithMetadata(file) &&
        isRunOutputFileKey(file.key, { workspaceId: null, ...run })
      ) {
        const downloadUrl = contractUrl(downloadWorkflowRunFileContract, {
          params: { id: run.workflowId, executionId: run.executionId, fileId: file.id },
        })
        window.open(downloadUrl, '_blank')
        return
      }

      let resolvedWorkspaceId = workspaceId
      if (!resolvedWorkspaceId && isExecutionFile) {
        resolvedWorkspaceId = extractWorkspaceIdFromExecutionKey(file.key) || undefined
      } else if (!resolvedWorkspaceId) {
        const segments = file.key.split('/')
        if (segments.length >= 2 && /^[a-f0-9-]{36}$/.test(segments[0])) {
          resolvedWorkspaceId = segments[0]
        }
      }

      if (isExecutionFile) {
        const serveUrl = `/api/files/serve/${encodeURIComponent(file.key)}?context=execution`
        window.open(serveUrl, '_blank')
        logger.info(`Opened execution file serve URL: ${serveUrl}`)
      } else {
        const viewerUrl = resolvedWorkspaceId ? getViewerUrl(file.key, resolvedWorkspaceId) : null

        if (viewerUrl) {
          router.push(viewerUrl)
          logger.info(`Navigated to viewer URL: ${viewerUrl}`)
        } else {
          logger.warn(
            `Could not construct viewer URL for file: ${file.name}, falling back to serve URL`
          )
          const serveUrl = `/api/files/serve/${encodeURIComponent(file.key)}?context=workspace`
          window.open(serveUrl, '_blank')
        }
      }
    } catch (error) {
      logger.error(`Failed to download file ${file.name}:`, error)
    }
  }

  return (
    <div className='flex flex-col gap-1 rounded-md bg-[var(--surface-1)] px-2 py-1.5'>
      <div className='flex min-w-0 items-center justify-between gap-2'>
        <span className='min-w-0 flex-1 truncate text-caption text-[var(--text-secondary)]'>
          {file.name}
        </span>
        <span className='shrink-0 text-caption text-[var(--text-tertiary)]'>
          {formatFileSize(file.size)}
        </span>
      </div>

      <div className='flex items-center justify-between'>
        <span className='text-xs text-[var(--text-subtle)]'>
          {file.type}
          {file.version === undefined ? '' : ` · v${file.version}`}
        </span>
        <Button
          variant='ghost'
          className='h-[20px]! px-1.5! py-0! text-xs'
          onClick={handleDownload}
        >
          <Download className='mr-1 size-[10px]' />
          Download
        </Button>
      </div>
    </div>
  )
}

export function FileCards({ files, isExecutionFile = false, run, workspaceId }: FileCardsProps) {
  if (!files || files.length === 0) {
    return null
  }

  return (
    <div className='mt-1 flex flex-col gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 dark:bg-transparent'>
      <span className='text-caption text-[var(--text-tertiary)]'>Files ({files.length})</span>
      {files.map((file, index) => (
        <FileCard
          key={file.id || `file-${index}`}
          file={file}
          isExecutionFile={isExecutionFile}
          run={run}
          workspaceId={workspaceId}
        />
      ))}
    </div>
  )
}
