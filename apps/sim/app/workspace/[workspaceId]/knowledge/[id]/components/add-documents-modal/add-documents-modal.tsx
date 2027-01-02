'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  activityListClass,
  ActivityRow,
  Button,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  Spinner,
} from '@sim/emcn'
import { RefreshCw, X } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import {
  assertMultiFileUploadAdmission,
  MultiFileUploadAdmissionError,
} from '@/lib/uploads/client/admission'
import { formatFileSize, validateKnowledgeBaseFile } from '@/lib/uploads/utils/file'
import { ACCEPT_ATTRIBUTE } from '@/lib/uploads/utils/validation'
import { useResourceWorkspaceId } from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'
import { useKnowledgeUpload } from '@/app/workspace/[workspaceId]/knowledge/hooks/use-knowledge-upload'

const logger = createLogger('AddDocumentsModal')

const UPLOADING_REASON = 'Wait for uploads to finish'

interface AddDocumentsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  knowledgeBaseId: string
}

export function AddDocumentsModal({ open, onOpenChange, knowledgeBaseId }: AddDocumentsModalProps) {
  const workspaceId = useResourceWorkspaceId()
  const [files, setFiles] = useState<File[]>([])
  const [fileError, setFileError] = useState<string | null>(null)
  const [retryingIndexes, setRetryingIndexes] = useState<Set<number>>(() => new Set())

  const { isUploading, uploadProgress, uploadFiles, uploadError, clearError } = useKnowledgeUpload({
    workspaceId,
  })

  useEffect(() => {
    if (open) {
      setFiles([])
      setFileError(null)
      setRetryingIndexes(new Set())
      clearError()
    }
  }, [open, clearError])

  /** Handles close with upload guard */
  const handleOpenChange = useCallback(
    (newOpen: boolean) => {
      if (!newOpen) {
        if (isUploading) return
        setFiles([])
        setFileError(null)
        clearError()
        setRetryingIndexes(new Set())
      }
      onOpenChange(newOpen)
    },
    [isUploading, clearError, onOpenChange]
  )

  const handleClose = () => {
    handleOpenChange(false)
  }

  const processFiles = (selectedFiles: File[]) => {
    if (!selectedFiles || selectedFiles.length === 0) return

    try {
      assertMultiFileUploadAdmission(selectedFiles, { existingFiles: files })
      setFileError(null)
      const newFiles: File[] = []
      let hasError = false

      for (const file of selectedFiles) {
        const validationError = validateKnowledgeBaseFile(file)
        if (validationError) {
          setFileError(validationError)
          hasError = true
          continue
        }

        newFiles.push(file)
      }

      if (!hasError && newFiles.length > 0) {
        setFiles((prev) => [...prev, ...newFiles])
      }
    } catch (error) {
      if (error instanceof MultiFileUploadAdmissionError) {
        setFileError(error.message)
        return
      }
      logger.error('Error processing files:', error)
      setFileError("Couldn't process files")
    }
  }

  const removeFile = (index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index))
  }

  const handleRetryFile = async (index: number) => {
    const fileToRetry = files[index]
    if (!fileToRetry) return

    setRetryingIndexes((prev) => new Set(prev).add(index))

    try {
      await uploadFiles([fileToRetry], knowledgeBaseId, {
        recipe: 'default',
      })
      removeFile(index)
    } catch (error) {
      logger.error('Error retrying file upload:', error)
    } finally {
      setRetryingIndexes((prev) => {
        const newSet = new Set(prev)
        newSet.delete(index)
        return newSet
      })
    }
  }

  const handleUpload = async () => {
    if (files.length === 0) return

    try {
      await uploadFiles(files, knowledgeBaseId, {
        recipe: 'default',
      })
      logger.info(`Successfully uploaded ${files.length} files`)
      handleClose()
    } catch (error) {
      logger.error('Error uploading files:', error)
    }
  }

  return (
    <ChipModal open={open} onOpenChange={handleOpenChange} srTitle='Upload documents' size='md'>
      <ChipModalHeader onClose={() => handleOpenChange(false)}>Upload documents</ChipModalHeader>

      <ChipModalBody>
        <ChipModalField
          type='file'
          title='Files'
          required
          accept={ACCEPT_ATTRIBUTE}
          multiple
          onChange={processFiles}
          description='Up to 20 files, 100 MB each, 500 MB total'
          error={fileError}
        />

        {files.length > 0 && (
          <ChipModalField type='custom' title='Selected files'>
            <ul className={activityListClass}>
              {files.map((file, index) => {
                const fileStatus = uploadProgress.fileStatuses?.[index]
                const isRetrying = retryingIndexes.has(index)
                const isFailed = fileStatus?.status === 'failed' && !isRetrying
                const isProcessing = fileStatus?.status === 'uploading' || isRetrying

                return (
                  <ActivityRow
                    key={`${file.name}-${file.size}`}
                    readOnly
                    density='compact'
                    title={
                      isFailed ? (
                        <span className='text-[var(--text-error)]'>{file.name}</span>
                      ) : (
                        file.name
                      )
                    }
                    textMetadata={formatFileSize(file.size)}
                    actions={
                      isProcessing ? (
                        <Spinner />
                      ) : (
                        <>
                          {isFailed && (
                            <Button
                              aria-label={`Retry uploading ${file.name}`}
                              type='button'
                              variant='quiet'
                              size='icon-sm'
                              onClick={() => handleRetryFile(index)}
                              disabled={isUploading}
                              disabledReason={UPLOADING_REASON}
                            >
                              <RefreshCw className='size-3.5' />
                            </Button>
                          )}
                          <Button
                            aria-label={`Remove ${file.name}`}
                            type='button'
                            variant='quiet'
                            size='icon-sm'
                            onClick={() => removeFile(index)}
                            disabled={isUploading}
                            disabledReason={UPLOADING_REASON}
                          >
                            <X className='size-3.5' />
                          </Button>
                        </>
                      )
                    }
                  />
                )
              })}
            </ul>
          </ChipModalField>
        )}

        {uploadError && <ChipModalError>{uploadError.message}</ChipModalError>}
      </ChipModalBody>

      <ChipModalFooter
        onCancel={handleClose}
        cancelDisabled={isUploading}
        primaryAction={{
          label: isUploading
            ? uploadProgress.stage === 'uploading'
              ? `Uploading ${uploadProgress.filesCompleted}/${uploadProgress.totalFiles}…`
              : uploadProgress.stage === 'processing'
                ? 'Processing…'
                : 'Uploading…'
            : 'Upload',
          onClick: () => void handleUpload(),
          disabled: files.length === 0 || isUploading,
        }}
      />
    </ChipModal>
  )
}
