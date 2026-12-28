'use client'

import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { ActivityRow, Chip, ChipSwitch, Section, TabStripAction, Tooltip } from '@sim/emcn'
import { ArrowUpRight, Workflow as WorkflowIcon } from '@sim/emcn/icons'
import { type QueryKey, useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { DashboardFeatureGate } from '@/components/dashboards/dashboard-feature-gate'
import { DashboardResource } from '@/components/dashboards/dashboard-resource'
import { EmptyState } from '@/components/empty-state/empty-state'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui/loading-status'
import { isApiClientError, isNotFoundRead, readableData } from '@/lib/api/client/errors'
import type { MothershipTableViewContext } from '@/lib/api/contracts/mothership-resources'
import type { GetWorkflowResponseData } from '@/lib/api/contracts/workflows'
import { prefersInPlaceNavigation } from '@/lib/desktop'
import type { FilePreviewSession } from '@/lib/mothership/request/session'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { getFileExtension, getMimeTypeFromExtension } from '@/lib/uploads/utils/file'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  FileViewer,
  isCsvStreamOnly,
  isMarkdownFile,
  isPreviewable,
  isTextEditable,
  type PreviewMode,
  previewModeOptions,
  resolveFileCategory,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer'
import type { BrowserPanelOverlayController } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-panel-occlusion'
import { BrowserSession } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-session'
import { GenericResourceContent } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/generic-resource-content'
import { TerminalSession } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/terminal-session/terminal-session'
import { useEmbeddedWorkspaceFile } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/use-embedded-workspace-file'
import { RESOURCE_TAB_ICON_CLASS } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tab-controls'
import { hasRenderableFilePreviewContent } from '@/app/workspace/[workspaceId]/home/hooks/preview'
import type { MothershipResource } from '@/app/workspace/[workspaceId]/home/types'
import { KnowledgeBase } from '@/app/workspace/[workspaceId]/knowledge/[id]/base'
import { LogDetailsContent } from '@/app/workspace/[workspaceId]/logs/components'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { Table } from '@/app/workspace/[workspaceId]/tables/[tableId]/table'
import { TestsFeatureGate, TestView } from '@/app/workspace/[workspaceId]/tests/components'
import { useFolders } from '@/hooks/queries/folders'
import { logKeys, useLogByExecutionId, useLogDetail } from '@/hooks/queries/logs'
import { useProjectFile } from '@/hooks/queries/projects'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'
import { tableKeys } from '@/hooks/queries/utils/table-keys'
import { workflowTestKeys } from '@/hooks/queries/workflow-tests'
import { useWorkflowDetailIntoList, useWorkflows, workflowKeys } from '@/hooks/queries/workflows'
import { useWorkspaceHostContextQuery } from '@/hooks/queries/workspace-host'
import {
  createProjectFileContentSource,
  createWorkspaceFileContentSource,
} from '@/hooks/use-file-content-source'
import { useTableViewPinStore } from '@/stores/table/view-pin/store'

const Workflow = lazy(() => import('@/app/workspace/[workspaceId]/w/[workflowId]/workflow'))

interface ResourceLoadingProps {
  label: string
}

/** A resource that is still loading: the view's loading line, centred in the panel. */
function ResourceLoading({ label }: ResourceLoadingProps) {
  return (
    <div className='flex h-full'>
      <LoadingStatus>{label}</LoadingStatus>
    </div>
  )
}

const WORKFLOW_LOADING = <ResourceLoading label='Loading workflow…' />

const FILE_NOT_FOUND = <EmptyState title='File not found' inset='page' />

/**
 * Opens an internal app link the way the host expects: a new browser tab on the
 * web, and the current view in the desktop app, whose shell would otherwise turn
 * the same-origin `window.open` into a second Sim window.
 */
function useOpenInternalLink() {
  const router = useRouter()
  return useCallback(
    (href: string) => {
      if (prefersInPlaceNavigation()) {
        router.push(href)
        return
      }
      window.open(href, '_blank')
    },
    [router]
  )
}

interface ResourceContentProps {
  workspaceId: string
  desktopScopeId: string
  onTableViewContextChange?: (tableId: string, context: MothershipTableViewContext) => void
  resource: MothershipResource
  previewSession?: FilePreviewSession | null
  isAgentResponding?: boolean
  previewContextKey?: string
  /**
   * Whether this resource is on screen. The persistent panels (browser,
   * terminal) stand down document-wide observers while hidden, and a file gives
   * up Cmd/Ctrl+F while the panel is collapsed. Defaults to visible.
   */
  visible?: boolean
  /** Registers the active browser's targeted renderer-overlay handshake. */
  onBrowserOverlayControllerChange?: (controller: BrowserPanelOverlayController | null) => void
  /** Called once a log's read confirms it no longer exists, so the chat drops its tab. */
  onNotFound?: (resource: MothershipResource) => void
}

const STREAMING_EPOCH = new Date(0)

/**
 * Grace window kept locked after the agent stops streaming into the file, so the lock bridges the
 * gaps between the file subagent's sequential edit sections instead of flickering open between them.
 */
const AGENT_EDIT_LOCK_GRACE_MS = 1500

/**
 * Holds the editor read-only while the agent is actively writing to the file, plus a short grace so
 * brief gaps between edit sections don't unlock it. Releases as soon as the turn ends
 * (`isAgentResponding` false) so the file becomes editable the moment the agent is done, even when
 * the surrounding turn keeps running — the completed preview session otherwise lingers all turn.
 */
function useAgentFileEditLock(isStreamingToFile: boolean, isAgentResponding: boolean): boolean {
  const [locked, setLocked] = useState(isStreamingToFile)
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (graceTimerRef.current !== null) {
      clearTimeout(graceTimerRef.current)
      graceTimerRef.current = null
    }
    if (isStreamingToFile) {
      setLocked(true)
      return
    }
    if (!isAgentResponding) {
      setLocked(false)
      return
    }
    graceTimerRef.current = setTimeout(() => {
      graceTimerRef.current = null
      setLocked(false)
    }, AGENT_EDIT_LOCK_GRACE_MS)
    return () => {
      if (graceTimerRef.current !== null) {
        clearTimeout(graceTimerRef.current)
        graceTimerRef.current = null
      }
    }
  }, [isStreamingToFile, isAgentResponding])

  return locked
}

/** The active resource's page in the panel, each kind embedded as its own page shows it. */
export const ResourceContent = memo(function ResourceContent({
  workspaceId,
  desktopScopeId,
  resource,
  onTableViewContextChange,
  previewSession,
  isAgentResponding,
  previewContextKey,
  visible = true,
  onBrowserOverlayControllerChange,
  onNotFound,
}: ResourceContentProps) {
  const observedTableViewRef = useRef<{ tableId: string; viewId?: string } | null>(null)

  useEffect(() => {
    const previous = observedTableViewRef.current
    const next =
      resource.type === 'table' ? { tableId: resource.id, viewId: resource.viewId } : null
    observedTableViewRef.current = next
    if (!next?.viewId || (previous?.tableId === next.tableId && previous.viewId === next.viewId)) {
      return
    }
    /**
     * Pinned on mount as well as on later changes. `initialViewId` alone is not
     * enough: the table honours it only while its views query already carries
     * that id, and a cached list from before the agent wrote the view resolves
     * it to nothing. Adoption then settles on the default and never revisits
     * the id, so the restored view is lost until the tab is reopened. The pin
     * waits for the refetch instead, and costs nothing when adoption already
     * applied the same view — the table consumes it without touching the URL.
     */
    useTableViewPinStore.getState().pin(next.tableId, next.viewId)
  }, [resource.id, resource.type, resource.viewId])

  const reportTableView = useCallback(
    (context: MothershipTableViewContext) => {
      onTableViewContextChange?.(resource.id, context)
    },
    [onTableViewContextChange, resource.id]
  )
  const streamFileName = previewSession?.fileName || 'file.md'
  const syntheticFile = useMemo(() => {
    const ext = getFileExtension(streamFileName)
    const SOURCE_MIME_MAP: Record<string, string> = {
      pptx: 'text/x-pptxgenjs',
      docx: 'text/x-docxjs',
      pdf: 'text/x-pdflibjs',
    }
    const type = SOURCE_MIME_MAP[ext] ?? getMimeTypeFromExtension(ext)
    return {
      id: 'streaming-file',
      workspaceId,
      name: streamFileName,
      key: '',
      path: '',
      size: 0,
      type,
      uploadedBy: '',
      uploadedAt: STREAMING_EPOCH,
      updatedAt: STREAMING_EPOCH,
    }
  }, [workspaceId, streamFileName])

  const disableStreamingAutoScroll = previewSession?.operation === 'patch'
  // `append`/`patch` stream complete full-file snapshots (built on the existing file), so the editor
  // applies each live. `create`/`update` are streamed from scratch and would collapse an open doc, so
  // the editor holds until settle. See the rich-markdown streaming tick.
  const streamIsIncremental =
    previewSession?.operation === 'append' || previewSession?.operation === 'patch'
  const isTextPreview =
    !!previewSession && resolveFileCategory(null, previewSession.fileName) === 'text-editable'
  // Feed streamed content only while actively streaming. On completion the session keeps
  // `previewText` for history, but clearing it here lets the editor reconcile to the agent's
  // server-side write and hand off to the editable surface (the agent persists, not the editor).
  const textStreamingContent =
    isTextPreview &&
    previewSession?.status === 'streaming' &&
    typeof previewSession?.previewText === 'string' &&
    hasRenderableFilePreviewContent(previewSession)
      ? previewSession.previewText
      : undefined

  const isAgentEditing = useAgentFileEditLock(
    previewSession?.status === 'streaming',
    Boolean(isAgentResponding)
  )

  if (resource.id === 'streaming-file') {
    return (
      <div className='flex h-full flex-col overflow-hidden'>
        <FileViewer
          file={syntheticFile}
          workspaceId={workspaceId}
          canEdit={false}
          previewMode='preview'
          streamingContent={textStreamingContent}
          isAgentEditing={isAgentEditing}
          streamIsIncremental={streamIsIncremental}
          disableStreamingAutoScroll={disableStreamingAutoScroll}
          previewContextKey={previewContextKey}
        />
      </div>
    )
  }

  switch (resource.type) {
    case 'table':
      return (
        <Table
          key={resource.id}
          workspaceId={workspaceId}
          tableId={resource.id}
          embedded
          initialViewId={resource.viewId}
          onViewContextChange={reportTableView}
        />
      )

    case 'dashboard':
      return (
        <DashboardFeatureGate>
          <DashboardResource key={resource.id} workspaceId={workspaceId} />
        </DashboardFeatureGate>
      )
    case 'test':
      return (
        <TestsFeatureGate>
          <EmbeddedTest key={resource.id} workspaceId={workspaceId} name={resource.id} />
        </TestsFeatureGate>
      )
    case 'file':
      return (
        <EmbeddedFile
          key={resource.id}
          workspaceId={workspaceId}
          fileId={resource.id}
          filePath={resource.path}
          streamingContent={
            previewSession?.fileId === resource.id ? textStreamingContent : undefined
          }
          isAgentEditing={isAgentEditing}
          streamIsIncremental={streamIsIncremental}
          streamOperation={previewSession?.operation}
          disableStreamingAutoScroll={disableStreamingAutoScroll}
          previewContextKey={previewContextKey}
          enableFind={visible}
        />
      )

    case 'workflow':
      return (
        <EmbeddedWorkflow key={resource.id} workspaceId={workspaceId} workflowId={resource.id} />
      )

    case 'knowledgebase':
      return (
        <KnowledgeBase
          key={resource.id}
          id={resource.id}
          knowledgeBaseName={resource.title}
          workspaceId={workspaceId}
          embedded
        />
      )

    case 'folder':
      return <EmbeddedFolder key={resource.id} workspaceId={workspaceId} folderId={resource.id} />

    case 'log':
      return (
        <EmbeddedLog
          key={resource.id}
          workspaceId={workspaceId}
          logId={resource.id}
          executionId={resource.executionId}
          onNotFound={onNotFound ? () => onNotFound(resource) : undefined}
        />
      )

    case 'generic':
      return <GenericResourceContent key={resource.id} />

    case 'browser':
      // One panel serves every browser tab of the chat: the desktop app
      // composites whichever page is selected, so switching tabs must not
      // remount it.
      return (
        <BrowserSession
          key={desktopScopeId}
          scopeId={desktopScopeId}
          visible={visible}
          onOverlayControllerChange={onBrowserOverlayControllerChange}
        />
      )

    case 'terminal':
      // One panel serves every terminal tab of the chat, keeping each shell's
      // emulator alive across tab switches.
      return <TerminalSession key={desktopScopeId} scopeId={desktopScopeId} visible={visible} />

    default:
      return null
  }
})

interface ResourcePageTarget {
  /** The file's id once its record shows it has a Files page; a chat upload has none. */
  fileId?: string
  executionId?: string
  dashboardsEnabled: boolean
  testsEnabled: boolean
}

/** The record's own page under its workspace, or null when it has none to open. */
function resourcePagePath(resource: MothershipResource, target: ResourcePageTarget) {
  switch (resource.type) {
    case 'workflow':
      return `w/${resource.id}`
    case 'table':
      return `tables/${resource.id}`
    case 'knowledgebase':
      return `knowledge/${resource.id}`
    case 'file':
      return target.fileId ? `files/${encodeURIComponent(target.fileId)}` : null
    case 'log':
      return target.executionId ? `logs?executionId=${target.executionId}` : 'logs'
    case 'dashboard':
      return target.dashboardsEnabled ? 'dashboards' : null
    case 'test':
      return target.testsEnabled ? `tests/${resource.id}` : null
    default:
      return null
  }
}

interface ResourceOpenActionProps {
  workspaceId: string
  resource: MothershipResource
  /** The record's name as its tab shows it now, so a rename reaches the accessible name. */
  title: string
  /** Organization chat: offer Open only once the viewer can reach the record's workspace. */
  organizationId?: string
}

/** The read the panel's view of the record makes, or null for a kind with none to check. */
function resourceContentQueryKey(
  workspaceId: string,
  resource: MothershipResource
): QueryKey | null {
  switch (resource.type) {
    case 'workflow':
      return workflowKeys.state(resource.id)
    case 'table':
      return tableKeys.detail(resource.id)
    case 'knowledgebase':
      return knowledgeKeys.detail(resource.id)
    case 'log':
      return resource.executionId
        ? logKeys.byExecution(workspaceId, resource.executionId)
        : logKeys.detail(workspaceId, resource.id)
    case 'test':
      return workflowTestKeys.detail(workspaceId, resource.id)
    default:
      return null
  }
}

/**
 * Whether the record is not here to open: the panel's own read came back not found, or a workflow
 * is archived or lives in another workspace. It reads that query's cached state without joining
 * it, so Open disappears with the "<Kind> not found" line, adds no read, and leaves the view's
 * query options alone.
 */
function useResourceNotHere(workspaceId: string, resource: MothershipResource) {
  const queryClient = useQueryClient()
  const queryKey = resourceContentQueryKey(workspaceId, resource)
  const subscribe = useCallback(
    (onChange: () => void) => queryClient.getQueryCache().subscribe(onChange),
    [queryClient]
  )
  return useSyncExternalStore(
    subscribe,
    () => {
      const state = queryKey ? queryClient.getQueryState(queryKey) : undefined
      if (!state) return false
      if (
        isNotFoundRead({
          isError: state.status === 'error',
          isSuccess: state.status === 'success',
          error: state.error,
          data: state.data,
        })
      )
        return true
      if (resource.type !== 'workflow') return false
      const workflow = queryClient.getQueryData<GetWorkflowResponseData>(
        workflowKeys.state(resource.id)
      )
      return Boolean(
        workflow &&
        (workflow.archivedAt || (workflow.workspaceId && workflow.workspaceId !== workspaceId))
      )
    },
    () => false
  )
}

/** The tab's one command: its record's own page, beside the chat. */
export function ResourceOpenAction({
  workspaceId,
  resource,
  title,
  organizationId,
}: ResourceOpenActionProps) {
  const openInternalLink = useOpenInternalLink()
  const host = useWorkspaceHostContextQuery(organizationId ? workspaceId : '')
  const dashboardsEnabled = useFeatureFlag('dashboards')
  const testsEnabled = useFeatureFlag('workflow-tests')
  const { file } = useEmbeddedWorkspaceFile(
    workspaceId,
    resource.type === 'file' ? resource.id : '',
    resource.type === 'file' ? resource.path : undefined
  )
  const { data: log } = useLogDetail(
    resource.type === 'log' && !resource.executionId ? resource.id : undefined,
    workspaceId
  )
  const path = resourcePagePath(resource, {
    fileId: file && file.vfsNamespace !== 'uploads' ? file.id : undefined,
    executionId: resource.executionId ?? log?.executionId ?? undefined,
    dashboardsEnabled,
    testsEnabled,
  })
  const notHere = useResourceNotHere(workspaceId, resource)
  const reachable =
    !organizationId ||
    (host.data?.workspace.id === workspaceId && host.data.hostOrganizationId === organizationId)
  if (!path || notHere || !reachable) return null
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <TabStripAction
          onClick={() => openInternalLink(`/workspace/${workspaceId}/${path}`)}
          aria-label={`Open ${title}`}
        >
          <ArrowUpRight className={RESOURCE_TAB_ICON_CLASS} />
        </TabStripAction>
      </Tooltip.Trigger>
      <Tooltip.Content>Open</Tooltip.Content>
    </Tooltip.Root>
  )
}

interface EmbeddedWorkflowProps {
  workspaceId: string
  workflowId: string
}

function EmbeddedWorkflow({ workspaceId, workflowId }: EmbeddedWorkflowProps) {
  const { data: workflowList } = useWorkflows(workspaceId)
  const workflowExists = (workflowList ?? []).some((workflow) => workflow.id === workflowId)

  if (!workflowExists) {
    return <ResolveEmbeddedWorkflow workspaceId={workspaceId} workflowId={workflowId} />
  }

  return (
    <Suspense fallback={WORKFLOW_LOADING}>
      <Workflow workspaceId={workspaceId} workflowId={workflowId} embedded />
    </Suspense>
  )
}

/** Shown only while the workspace's workflow list is missing this workflow. */
function ResolveEmbeddedWorkflow({ workspaceId, workflowId }: EmbeddedWorkflowProps) {
  const openInternalLink = useOpenInternalLink()
  const canonicalQuery = useWorkflowDetailIntoList(workspaceId, workflowId)
  const canonical = readableData(canonicalQuery)

  if (canonicalQuery.isPending) return WORKFLOW_LOADING

  const loadError =
    canonicalQuery.isError && !isNotFoundRead(canonicalQuery) ? (
      <QueryLoadError query={canonicalQuery} fallback="Couldn't load workflow" />
    ) : null

  if (!canonical) return loadError ?? <EmptyState title='Workflow not found' inset='page' />

  const isElsewhere = Boolean(canonical.workspaceId) && canonical.workspaceId !== workspaceId
  const isOpening = canonical.workspaceId === workspaceId && !canonical.archivedAt

  return (
    <>
      {loadError}
      {isElsewhere ? (
        <EmptyState
          title={canonical.name}
          inset='page'
          action={
            <Chip
              variant='primary'
              onClick={() =>
                openInternalLink(`/workspace/${canonical.workspaceId}/w/${workflowId}`)
              }
            >
              Open in its workspace
            </Chip>
          }
        />
      ) : isOpening ? (
        WORKFLOW_LOADING
      ) : (
        <EmptyState title='Workflow not found' inset='page' />
      )}
    </>
  )
}

interface EmbeddedFileProps {
  workspaceId: string
  fileId: string
  filePath?: string
  streamingContent?: string
  isAgentEditing?: boolean
  streamIsIncremental?: boolean
  streamOperation?: string
  disableStreamingAutoScroll?: boolean
  previewContextKey?: string
  enableFind: boolean
}

function EmbeddedFile({
  workspaceId,
  fileId,
  filePath,
  streamingContent,
  isAgentEditing,
  streamIsIncremental,
  streamOperation,
  disableStreamingAutoScroll = false,
  previewContextKey,
  enableFind,
}: EmbeddedFileProps) {
  const { hasEditRole } = useUserPermissionsContext()
  const [previewMode, setPreviewMode] = useState<PreviewMode>('preview')
  const { file, isResolving, error, retry } = useEmbeddedWorkspaceFile(
    workspaceId,
    fileId,
    filePath
  )
  const isUpload = file?.vfsNamespace === 'uploads'
  const contentSource = useMemo(
    () =>
      isUpload
        ? createWorkspaceFileContentSource(workspaceId, undefined, file?.storageContext)
        : undefined,
    [isUpload, workspaceId, file?.storageContext]
  )

  if (!file && isResolving) return <ResourceLoading label='Loading file…' />

  const loadError = error ? (
    <QueryLoadError
      query={{ error, isFetching: isResolving, refetch: retry }}
      fallback="Couldn't load file"
    />
  ) : null

  if (!file) return loadError ?? FILE_NOT_FOUND

  // A chat upload renders read-only and has no source or split view to switch to.
  const viewOptions =
    !isUpload &&
    isPreviewable(file) &&
    !isMarkdownFile(file) &&
    !isCsvStreamOnly(file) &&
    file.type !== SIM_PAGE_CONTENT_TYPE
      ? previewModeOptions({ canEdit: hasEditRole, split: isTextEditable(file) })
      : null

  return (
    <Resource>
      {viewOptions && (
        <Resource.Options
          aside={
            <ChipSwitch
              aria-label='View mode'
              options={viewOptions}
              value={previewMode}
              onChange={setPreviewMode}
            />
          }
        />
      )}
      {loadError}
      <FileViewer
        key={file.id}
        file={file}
        workspaceId={workspaceId}
        canEdit={hasEditRole && !isUpload}
        readOnly={isUpload}
        contentSource={contentSource}
        previewMode={viewOptions ? previewMode : undefined}
        streamingContent={streamingContent}
        isAgentEditing={isAgentEditing}
        streamIsIncremental={streamIsIncremental}
        streamOperation={streamOperation}
        disableStreamingAutoScroll={disableStreamingAutoScroll}
        previewContextKey={previewContextKey}
        collaborative={!isUpload}
        enableFind={enableFind}
      />
    </Resource>
  )
}

interface EmbeddedTestProps {
  workspaceId: string
  name: string
}

/** A test under the same view switch its page has: source, results, or both. */
function EmbeddedTest({ workspaceId, name }: EmbeddedTestProps) {
  const { hasEditRole } = useUserPermissionsContext()
  const [previewMode, setPreviewMode] = useState<PreviewMode>('preview')
  return (
    <Resource>
      <Resource.Options
        aside={
          <ChipSwitch
            aria-label='View mode'
            options={previewModeOptions({ canEdit: hasEditRole, split: true })}
            value={previewMode}
            onChange={setPreviewMode}
          />
        }
      />
      <TestView workspaceId={workspaceId} name={name} previewMode={previewMode} />
    </Resource>
  )
}

interface EmbeddedProjectFileProps {
  projectId: string
  fileId: string
  /** Whether the file claims Cmd/Ctrl+F: off while the panel holding it is collapsed. */
  enableFind: boolean
}

/**
 * Read-only view of a Project-owned file. Bytes come through the Project file routes, so the viewer
 * never addresses a workspace with a Project id; editing stays on the Project surface.
 */
export function EmbeddedProjectFile({ projectId, fileId, enableFind }: EmbeddedProjectFileProps) {
  const projectFileQuery = useProjectFile(projectId, fileId)
  const projectFile = readableData(projectFileQuery)
  const contentSource = useMemo(
    () => createProjectFileContentSource(projectId, fileId),
    [projectId, fileId]
  )
  const file = useMemo<WorkspaceFileRecord | undefined>(
    () => projectFile && { ...projectFile, workspaceId: projectId },
    [projectFile, projectId]
  )

  if (projectFileQuery.isLoading) return <ResourceLoading label='Loading file…' />

  const loadError =
    projectFileQuery.isError && !isNotFoundRead(projectFileQuery) ? (
      <QueryLoadError query={projectFileQuery} fallback="Couldn't load file" />
    ) : null

  if (!file) return loadError ?? FILE_NOT_FOUND

  return (
    <div className='flex h-full flex-col overflow-hidden'>
      {loadError}
      <FileViewer
        key={file.id}
        file={file}
        workspaceId={projectId}
        contentSource={contentSource}
        canEdit={false}
        readOnly
        enableFind={enableFind}
      />
    </div>
  )
}

interface EmbeddedFolderProps {
  workspaceId: string
  folderId: string
}

function EmbeddedFolder({ workspaceId, folderId }: EmbeddedFolderProps) {
  const openInternalLink = useOpenInternalLink()
  const folders = useFolders(workspaceId)
  const workflows = useWorkflows(workspaceId)
  const folderList = readableData(folders)
  const workflowList = readableData(workflows) ?? []

  const folder = folderList?.find((f) => f.id === folderId)
  const folderWorkflows = workflowList.filter((w) => w.folderId === folderId)

  if (folders.isPending) return <ResourceLoading label='Loading folder…' />

  const loadErrors = (
    <>
      {folders.error && <QueryLoadError query={folders} fallback="Couldn't load folders" />}
      {workflows.error && <QueryLoadError query={workflows} fallback="Couldn't load workflows" />}
    </>
  )

  if (!folder) {
    return folderList ? <EmptyState title='Folder not found' inset='page' /> : loadErrors
  }

  return (
    <div className='flex h-full flex-col overflow-y-auto px-4 py-2.5 md:px-page-inline'>
      {loadErrors}
      <Section label={folder.name} size='sm' empty='No workflows in this folder'>
        {folderWorkflows.map((w) => (
          <ActivityRow
            density='regular'
            key={w.id}
            leading={<WorkflowIcon />}
            title={w.name}
            onOpen={() => openInternalLink(`/workspace/${workspaceId}/w/${w.id}`)}
          />
        ))}
      </Section>
    </div>
  )
}

interface EmbeddedLogProps {
  workspaceId: string
  logId: string
  executionId?: string
  onNotFound?: () => void
}

/** A log resource may be addressed by its execution before its storage-row ID is known. */
function useEmbeddedLog(workspaceId: string, logId: string, executionId?: string) {
  const detail = useLogDetail(logId, workspaceId, { enabled: !executionId })
  const execution = useLogByExecutionId(workspaceId, executionId)
  return executionId ? execution : detail
}

function EmbeddedLog({ workspaceId, logId, executionId, onNotFound }: EmbeddedLogProps) {
  const logQuery = useEmbeddedLog(workspaceId, logId, executionId)
  const log = readableData(logQuery)
  const deleted = isApiClientError(logQuery.error) && logQuery.error.status === 404
  const reportNotFound = useEffectEvent(() => onNotFound?.())

  useEffect(() => {
    if (deleted) reportNotFound()
  }, [deleted])

  if (logQuery.isLoading) return <ResourceLoading label='Loading log…' />

  const loadError =
    logQuery.error && !isNotFoundRead(logQuery) ? (
      <QueryLoadError query={logQuery} fallback="Couldn't load log" />
    ) : null

  if (!log) return loadError ?? <EmptyState title='Log not found' inset='page' />

  return (
    <div className='flex h-full flex-col overflow-hidden px-4 py-2.5 md:px-page-inline'>
      {loadError}
      <LogDetailsContent log={log} />
    </div>
  )
}
