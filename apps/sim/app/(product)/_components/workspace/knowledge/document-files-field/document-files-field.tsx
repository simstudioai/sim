'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { FileField } from '@sim/emcn/field/file-field'
import { Icon } from '@sim/emcn/icon'
import { Spinner, StatusText } from '@sim/emcn/status'
import { RecordRows } from '@/app/(product)/_components/workspace/record-rows/record-rows'
import {
  ACCEPT_ATTRIBUTE,
  assertMultiFileUploadAdmission,
  type FileUploadStatus,
  formatFileSize,
  MultiFileUploadAdmissionError,
  validateKnowledgeBaseFile,
} from '@/app/(product)/_lib/data/knowledge'

/** One file on disk, however many times it is chosen. */
function fileKey(file: File) {
  return `${file.name}-${file.size}-${file.lastModified}`
}

/** Why these files cannot join the ones already chosen: too many, too large or an unread format. */
function admissionError(chosen: File[], files: readonly File[]) {
  try {
    assertMultiFileUploadAdmission(chosen, { existingFiles: [...files] })
  } catch (error) {
    return error instanceof MultiFileUploadAdmissionError
      ? error.message
      : 'These files could not be added. Try again.'
  }
  for (const file of chosen) {
    const problem = validateKnowledgeBaseFile(file)
    if (problem) return problem
  }
}

interface DocumentFilesFieldProps {
  label: string
  optional?: boolean
  files: readonly File[]
  onFilesChange: (files: File[]) => void
  /** Where a file's upload stands, once it has been sent. */
  statusOf: (file: File) => Pick<FileUploadStatus, 'status' | 'progress'> | undefined
  uploading: boolean
  /** Sends one failed file again; absent where the whole form is submitted again instead. */
  onRetry?: (file: File) => void
}

/**
 * The files to index as documents: a drop zone, then each chosen file as a row with its size, its
 * progress while it is sent, or that it failed. A file the base cannot take is refused here, with
 * the reason on the field.
 */
export function DocumentFilesField({
  label,
  optional,
  files,
  onFilesChange,
  statusOf,
  uploading,
  onRetry,
}: DocumentFilesFieldProps) {
  const [error, setError] = useState<string>()

  function add(chosen: File[]) {
    const listed = new Set(files.map(fileKey))
    const added = chosen.filter((file) => !listed.has(fileKey(file)))
    const problem = admissionError(added, files)
    setError(problem)
    if (!problem) onFilesChange([...files, ...added])
  }

  return (
    <>
      <FileField
        label={label}
        optional={optional}
        multiple
        accept={ACCEPT_ATTRIBUTE}
        prompt='Choose up to 20 files or drag them here'
        error={error}
        disabled={uploading}
        onFilesChange={add}
      />
      {files.length > 0 && (
        <RecordRows label='Selected files' empty='No files selected' bounded>
          {files.map((file) => {
            const upload = statusOf(file)
            const sending = upload?.status === 'uploading' || upload?.status === 'pending'
            const failed = upload?.status === 'failed'
            const size = formatFileSize(file.size, { includeBytes: true })
            return (
              <ActivityRow
                key={fileKey(file)}
                density='compact'
                readOnly
                leading={<Icon name='I075' />}
                title={file.name}
                detail={
                  sending && upload.progress !== undefined
                    ? `${Math.round(upload.progress)}% of ${size}`
                    : size
                }
                detailContent={
                  failed ? <StatusText label='Upload failed' intent='danger' /> : undefined
                }
                actions={
                  sending ? (
                    <Spinner />
                  ) : (
                    <>
                      {failed && onRetry && (
                        <Button
                          label='Retry'
                          aria-label={`Retry ${file.name}`}
                          iconLeft='I055'
                          disabled={uploading}
                          onClick={() => onRetry(file)}
                        />
                      )}
                      <Button
                        label='Remove'
                        aria-label={`Remove ${file.name}`}
                        iconLeft='I105'
                        disabled={uploading}
                        onClick={() => onFilesChange(files.filter((entry) => entry !== file))}
                      />
                    </>
                  )
                }
              />
            )
          })}
        </RecordRows>
      )}
    </>
  )
}
