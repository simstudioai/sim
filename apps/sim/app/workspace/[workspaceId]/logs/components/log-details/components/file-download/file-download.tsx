'use client'

import { Chip } from '@sim/emcn'
import { Download } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { contractUrl } from '@/lib/api/client/request'
import { downloadWorkflowRunFileContract } from '@/lib/api/contracts/workflows'
import { isSafeHttpUrl } from '@/lib/core/utils/urls'
import { isUserFileWithMetadata } from '@/lib/core/utils/user-file'
import { formatFileSize } from '@/lib/uploads/utils/file'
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
  run?: FileRun
}

interface FileCardProps {
  file: FileData
  run?: FileRun
}

/** One file a run produced: a URL input opens directly, a run output through the run, and any other execution file through the execution serve route. */
function FileCard({ file, run }: FileCardProps) {
  const handleDownload = () => {
    try {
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

      window.open(`/api/files/serve/${encodeURIComponent(file.key)}?context=execution`, '_blank')
    } catch (error) {
      logger.error('Failed to download run file', { fileId: file.id, error })
    }
  }

  return (
    <div className='flex flex-col gap-1 rounded-md bg-[var(--surface-1)] px-2 py-1.5'>
      <div className='flex min-w-0 items-center justify-between gap-2'>
        <span className='min-w-0 flex-1 truncate text-caption text-[var(--text-muted)]'>
          {file.name}
        </span>
        <span className='shrink-0 text-caption text-[var(--text-muted)]'>
          {formatFileSize(file.size)}
        </span>
      </div>

      <div className='flex items-center justify-between'>
        <span className='text-caption text-[var(--text-muted)]'>
          {file.type}
          {file.version === undefined ? '' : ` · v${file.version}`}
        </span>
        <Chip size='sm' leftIcon={Download} onClick={handleDownload}>
          Download
        </Chip>
      </div>
    </div>
  )
}

export function FileCards({ files, run }: FileCardsProps) {
  if (!files || files.length === 0) {
    return null
  }

  return (
    <div className='mt-1 flex flex-col gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 dark:bg-transparent'>
      <span className='text-caption text-[var(--text-muted)]'>Files ({files.length})</span>
      {files.map((file, index) => (
        <FileCard key={file.id || `file-${index}`} file={file} run={run} />
      ))}
    </div>
  )
}
