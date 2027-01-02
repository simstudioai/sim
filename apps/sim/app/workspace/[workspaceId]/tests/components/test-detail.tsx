'use client'

import { useEffect, useState } from 'react'
import { ChipSwitch, toast } from '@sim/emcn'
import { PlayOutline } from '@sim/emcn/icons'
import { EmptyState } from '@/components/empty-state/empty-state'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError, isNotFoundRead } from '@/lib/api/client/errors'
import type { WorkflowTestDetail } from '@/lib/api/contracts/workflow-tests'
import { ErrorShell } from '@/app/workspace/[workspaceId]/components/error'
import { PENDING_CRUMB_LABEL } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { useResourceRouter } from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'
import {
  FileViewer,
  type PreviewMode,
  previewModeOptions,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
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

interface TestDetailProps extends TestTarget {
  /**
   * Rendered as a chat resource tab: no page header and no Run, as the table does. The tab row
   * opens the test's page.
   */
  embedded?: boolean
}

/** The test's page: the shared view under a control bar that switches its mode and runs it. */
export function TestDetail({ workspaceId, name, embedded = false }: TestDetailProps) {
  const router = useResourceRouter()
  const query = useWorkflowTest(workspaceId, name)
  const run = useTestRunAction({ workspaceId, name, running: isRunning(query.data) })
  const [previewMode, setPreviewMode] = useState<PreviewMode>('preview')
  const { hasEditRole } = useUserPermissionsContext()
  const viewOptions = previewModeOptions({ canEdit: hasEditRole, split: true })

  if (!embedded && isNotFoundRead(query)) return <ErrorShell title='Test not found' />

  return (
    <Resource>
      {!embedded && (
        <Resource.Header
          breadcrumbs={[
            {
              label: 'Tests',
              onClick: () => router.push(`/workspace/${workspaceId}/tests`),
            },
            { label: query.data?.test.title ?? (query.isPending ? PENDING_CRUMB_LABEL : name) },
          ]}
        />
      )}
      <Resource.Options
        inert={!query.data}
        aside={
          <ChipSwitch
            aria-label='View mode'
            options={viewOptions}
            value={previewMode}
            onChange={setPreviewMode}
          />
        }
        actions={run && !embedded ? [run] : undefined}
      />
      <TestView workspaceId={workspaceId} name={name} previewMode={previewMode} />
    </Resource>
  )
}

interface TestRunActionInput extends TestTarget {
  running: boolean
}

/** The Run action on a test's control bar; `null` for a reader. */
function useTestRunAction({ workspaceId, name, running }: TestRunActionInput) {
  const { hasEditRole } = useUserPermissionsContext()
  const runTests = useRunWorkflowTests(workspaceId)
  const unsaved = useTestRunSelectionStore(
    (state) => state.unsavedTests[testRunSelectionKey(workspaceId, name)] === true
  )
  const busy = running || runTests.isPending
  if (!hasEditRole) return null
  return {
    id: 'run',
    icon: PlayOutline,
    label: busy ? 'Running…' : 'Run',
    disabled: busy || unsaved,
    disabledReason: !busy && unsaved ? 'Save the test to run it' : undefined,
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
 * side by side. The results are what the file declared at its last save. Every save is checked on
 * the server; a refused save keeps the edit and says why in a notification that stays until a save
 * lands.
 */
function TestView({ workspaceId, name, previewMode }: TestViewProps) {
  const canEdit = useUserPermissionsContext().hasEditRole
  const query = useWorkflowTest(workspaceId, name)
  const refreshTest = useRefreshWorkflowTest(workspaceId, name)
  const setUnsaved = useTestRunSelectionStore((state) => state.setUnsaved)
  const testKey = testRunSelectionKey(workspaceId, name)
  const saveErrorId = `test-save:${testKey}`
  useEffect(
    () => () => {
      setUnsaved(testKey, false)
      toast.dismiss(saveErrorId)
    },
    [setUnsaved, testKey, saveErrorId]
  )
  const detail = query.data
  const file = useWorkspaceFileRecord(workspaceId, detail?.test.fileId ?? '', {
    enabled: Boolean(detail),
  })

  const failed = query.error ? query : file.error ? file : null
  const loadError = failed && <QueryLoadError query={failed} fallback="Couldn't load test" />
  if (isNotFoundRead(query) || file.data === null)
    return <EmptyState inset='page' title='Test not found' />
  if (isBlockingQueryError(query) || isBlockingQueryError(file)) return loadError
  if (!detail || !file.data) return <LoadingStatus>Loading test…</LoadingStatus>

  return (
    <div className='relative flex min-h-0 flex-1 flex-col'>
      {loadError}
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
          toastError("Couldn't save test", saveFailure, { id: saveErrorId, duration: 0 })
        }
        onSaveStatusChange={(status) => {
          if (status !== 'saved') return
          toast.dismiss(saveErrorId)
          refreshTest()
        }}
      />
    </div>
  )
}
