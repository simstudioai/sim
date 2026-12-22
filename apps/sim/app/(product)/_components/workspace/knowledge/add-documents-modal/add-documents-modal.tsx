'use client'

import { useState } from 'react'
import { Dialog } from '@sim/emcn/dialog'
import { getErrorMessage } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import { DocumentFilesField } from '@/app/(product)/_components/workspace/knowledge/document-files-field/document-files-field'
import { useKnowledgeUpload } from '@/app/(product)/_lib/data/knowledge'

/** The files a partly failed upload could not send; the rest arrived and leave the list. */
function failedFiles(details: unknown): File[] {
  const failed = toRecord(details).failedFiles
  if (!Array.isArray(failed)) return []
  return failed.flatMap((entry) => {
    const file = toRecord(entry).file
    return file instanceof File ? [file] : []
  })
}

interface AddDocumentsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  knowledgeBaseId: string
}

/**
 * Uploads documents into a base: up to 20 at once, each through a signed upload session, three in
 * parallel. Each file shows its own progress; one that fails can be retried on its own, and nothing
 * closes the dialog while files are on their way.
 */
export function AddDocumentsModal({
  open,
  onOpenChange,
  workspaceId,
  knowledgeBaseId,
}: AddDocumentsModalProps) {
  const [files, setFiles] = useState<File[]>([])
  const [failed, setFailed] = useState<ReadonlySet<File>>(() => new Set())
  const [batch, setBatch] = useState<readonly File[]>([])
  const upload = useKnowledgeUpload({ workspaceId })
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setFiles([])
      setFailed(new Set())
      upload.clearError()
    }
  }

  async function send(targets: File[]) {
    setBatch(targets)
    try {
      await upload.uploadFiles(targets, knowledgeBaseId, { recipe: 'default' })
      setFiles((current) => current.filter((file) => !targets.includes(file)))
      setFailed((current) => new Set([...current].filter((file) => !targets.includes(file))))
    } catch (error) {
      const left = failedFiles(toRecord(error).details)
      if (left.length > 0) {
        setFiles((current) =>
          current.filter((file) => !targets.includes(file) || left.includes(file))
        )
        setFailed((current) => new Set([...current, ...left]))
      }
      throw new Error(getErrorMessage(error, 'The documents could not be uploaded.'))
    } finally {
      setBatch([])
    }
  }

  const progress = upload.uploadProgress
  const label = upload.isUploading
    ? progress.stage === 'uploading'
      ? `Uploading ${progress.filesCompleted}/${progress.totalFiles}…`
      : progress.stage === 'processing'
        ? 'Processing…'
        : 'Uploading…'
    : 'Upload'

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && upload.isUploading) return
        onOpenChange(next)
      }}
      title='New documents'
      description='Add PDF, Office, text, HTML, JSON or YAML files up to 100 MB each'
      confirmLabel={label}
      confirmDisabled={files.length === 0}
      pending={upload.isUploading}
      onConfirm={() => send(files)}
    >
      <DocumentFilesField
        label='Files'
        files={files}
        onFilesChange={setFiles}
        statusOf={(file) => {
          const index = batch.indexOf(file)
          if (index >= 0) return progress.fileStatuses?.[index]
          return failed.has(file) ? { status: 'failed' } : undefined
        }}
        uploading={upload.isUploading}
        onRetry={(file) => void send([file]).catch(() => {})}
      />
    </Dialog>
  )
}
