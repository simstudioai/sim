'use client'

import { useEffect, useState } from 'react'
import { ChipSwitch } from '@sim/emcn'
import { Columns2, Eye, Pencil, PlayOutline, ShieldCheck } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { EmptyState } from '@/components/empty-state/empty-state'
import { ResourceLoadError } from '@/components/resource-states'
import { toastError } from '@/lib/api/client/error-toast'
import {
  getUserFacingErrorMessage,
  isBlockingQueryError,
  isNotFoundRead,
} from '@/lib/api/client/errors'
import type { WorkflowTestDetail } from '@/lib/api/contracts/workflow-tests'
import { ErrorShell } from '@/app/workspace/[workspaceId]/components/error'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  FileViewer,
  type PreviewMode,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { TestDashboard } from '@/app/workspace/[workspaceId]/tests/components/test-dashboard'
import {
  useRefreshWorkflowTest,
  useRunWorkflowTests,
  useWorkflowTest,
} from '@/hooks/queries/workflow-tests'
import { useWorkspaceFileRecord } from '@/hooks/queries/workspace-files'
import { testRunSelectionKey, useTestRunSelectionStore } from '@/stores/workflow-tests/store'

interface TestTarget {
  workspaceId: string
  name: string
}

/** Tests run here against the deployed workflows; Sim runs drafts while it edits them. */
const VERSION = 'deployed' as const

const PREVIEW_MODE_OPTIONS: { value: PreviewMode; label: string; icon: typeof Eye }[] = [
  { value: 'editor', label: 'Edit', icon: Pencil },
  { value: 'split', label: 'Split', icon: Columns2 },
  { value: 'preview', label: 'Preview', icon: Eye },
]

/** The test's page: the shared view under a control bar that switches its mode and runs it. */
export function TestDetail({ workspaceId, name }: TestTarget) {
  const router = useRouter()
  const query = useWorkflowTest(workspaceId, name)
  const run = useTestRunAction({ workspaceId, name, running: isRunning(query.data) })
  const [previewMode, setPreviewMode] = useState<PreviewMode>('preview')

  if (isNotFoundRead(query)) return <ErrorShell title='Test not found' />

  return (
    <Resource>
      <Resource.Header
        breadcrumbs={[
          {
            label: 'Tests',
            icon: ShieldCheck,
            onClick: () => router.push(`/workspace/${workspaceId}/tests`),
          },
          { label: query.data?.test.title ?? name },
        ]}
      />
      <Resource.Options
        aside={
          <ChipSwitch
            aria-label='View mode'
            options={PREVIEW_MODE_OPTIONS}
            value={previewMode}
            onChange={setPreviewMode}
          />
        }
        actions={run ? [run] : undefined}
      />
      <TestView workspaceId={workspaceId} name={name} previewMode={previewMode} />
    </Resource>
  )
}

interface TestRunActionInput extends TestTarget {
  running: boolean
}

/** The Run action for one test, shared by the page header and the chat tab; `null` for a reader. */
export function useTestRunAction({ workspaceId, name, running }: TestRunActionInput) {
  const canEdit = useUserPermissionsContext().canEdit === true
  const runTests = useRunWorkflowTests(workspaceId)
  const unsaved = useTestRunSelectionStore(
    (state) => state.unsavedTests[testRunSelectionKey(workspaceId, name)] === true
  )
  const busy = running || runTests.isPending
  if (!canEdit) return null
  return {
    id: 'run',
    icon: PlayOutline,
    label: busy ? 'Running…' : unsaved ? 'Unsaved' : 'Run',
    disabled: busy || unsaved,
    onSelect: () =>
      runTests.mutate(
        { version: VERSION, names: [name] },
        {
          onError: (error) => toastError("Couldn't run test", error),
        }
      ),
  }
}

function isRunning(detail: WorkflowTestDetail | undefined): boolean {
  return detail?.latestRun?.status === 'running'
}

interface TestViewProps extends TestTarget {
  previewMode: PreviewMode
}

/**
 * A test file shown the way an HTML file is: its source, its results as the preview, or both
 * side by side. The results are what the file declared at its last save. Shared by the test page
 * and its resource tab in Chat. Every save is checked on the server; a refused save keeps the
 * edit and says why above the editor.
 */
export function TestView({ workspaceId, name, previewMode }: TestViewProps) {
  const canEdit = useUserPermissionsContext().canEdit === true
  const query = useWorkflowTest(workspaceId, name)
  const refreshTest = useRefreshWorkflowTest(workspaceId, name)
  const [saveError, setSaveError] = useState<string | null>(null)
  const setUnsaved = useTestRunSelectionStore((state) => state.setUnsaved)
  const testKey = testRunSelectionKey(workspaceId, name)
  useEffect(() => () => setUnsaved(testKey, false), [setUnsaved, testKey])
  const detail = query.data
  const file = useWorkspaceFileRecord(workspaceId, detail?.test.fileId ?? '', {
    enabled: Boolean(detail),
  })

  const error = query.error ?? file.error
  const loadError = error ? (
    <ResourceLoadError
      message={getUserFacingErrorMessage(error, "Couldn't load test")}
      isRetrying={query.isFetching || file.isFetching}
      onRetry={() => void (query.error ? query.refetch() : file.refetch())}
    />
  ) : null
  if (isNotFoundRead(query) || file.data === null) return <EmptyState title='Test not found' />
  if (isBlockingQueryError(query) || isBlockingQueryError(file)) return loadError
  if (!detail || !file.data) return null

  return (
    <div className='relative flex min-h-0 flex-1 flex-col'>
      {loadError}
      {saveError && previewMode !== 'preview' && (
        <div
          role='alert'
          className='border-b border-[var(--border)] px-5 py-2.5 text-sm text-[var(--text-error)]'
        >
          <span className='text-[var(--text-primary)]'>Not saved: </span>
          <span className='font-mono text-caption whitespace-pre-wrap'>{saveError}</span>
        </div>
      )}
      <FileViewer
        key={file.data.id}
        file={file.data}
        workspaceId={workspaceId}
        canEdit={canEdit}
        previewMode={previewMode}
        preview={<TestDashboard workspaceId={workspaceId} name={name} detail={detail} />}
        sourceSide='end'
        enableFind
        onDirtyChange={(dirty) => setUnsaved(testKey, dirty)}
        onSaveError={(saveFailure) =>
          setSaveError(getErrorMessage(saveFailure, "Couldn't save test"))
        }
        onSaveStatusChange={(status) => {
          if (status !== 'saved') return
          setSaveError(null)
          refreshTest()
        }}
      />
    </div>
  )
}
