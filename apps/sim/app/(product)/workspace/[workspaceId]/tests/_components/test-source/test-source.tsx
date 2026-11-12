'use client'

import { useState } from 'react'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import { FileViewer } from '@/components/file-viewer/file-viewer'
import {
  useAddToChat,
  useWorkspaceFileRecord,
  workspaceFileRecordState,
} from '@/app/(product)/_lib/data/files'
import { useRefreshWorkflowTest } from '@/app/(product)/_lib/data/workflow-tests'
import styles from '@/app/(product)/workspace/[workspaceId]/tests/_components/test-source/test-source.module.css'

interface TestSourceProps {
  workspaceId: string
  name: string
  fileId: string
  canEdit: boolean
  /** Beside the results in their rail, or alone filling the page's working area. */
  placement: 'rail' | 'page'
  onDirtyChange: (dirty: boolean) => void
}

/**
 * A test's source file in the same editor Files opens it in, beside its results or alone. Every
 * save is checked on the server: a refused save keeps the edit and says why above the editor, and
 * an accepted one rereads the test, so its cases and freshness follow what was saved.
 */
export function TestSource({
  workspaceId,
  name,
  fileId,
  canEdit,
  placement,
  onDirtyChange,
}: TestSourceProps) {
  const record = useWorkspaceFileRecord(workspaceId, fileId)
  const refreshTest = useRefreshWorkflowTest(workspaceId, name)
  const [saveError, setSaveError] = useState<string | null>(null)
  const addToChat = useAddToChat()
  const state = workspaceFileRecordState(record)

  if (state === 'failed')
    return (
      <FailureNotice
        message={getErrorMessage(record.error, 'The test file could not be loaded.')}
        retrying={record.isFetching}
        onRetry={() => void record.refetch()}
      />
    )
  if (state === 'missing')
    return <InlineNotice intent='danger' message='This test’s file no longer exists.' />
  if (!record.data) return null

  return (
    <div className={styles.source} data-placement={placement}>
      {saveError && <InlineNotice intent='danger' title='Not saved' message={saveError} />}
      <div className={styles.editor}>
        <FileViewer
          key={record.data.id}
          file={record.data}
          workspaceId={workspaceId}
          canEdit={canEdit}
          previewMode='editor'
          enableFind
          onAddToChat={addToChat}
          onDirtyChange={onDirtyChange}
          onSaveError={(error) =>
            setSaveError(getErrorMessage(error, 'The test file was not saved'))
          }
          onSaveStatusChange={(status) => {
            if (status !== 'saved') return
            setSaveError(null)
            refreshTest()
          }}
        />
      </div>
    </div>
  )
}
