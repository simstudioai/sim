'use client'

import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { INTEGRATION_METADATA } from '@sim/deployment-config/integration-metadata'
import { ActivityRow, ChipLink, ChipSwitch, Section, TabStripAction } from '@sim/emcn'
import { ArrowUpRight, Workflow as WorkflowIcon } from '@sim/emcn/icons'
import { type QueryKey, useQueryClient } from '@tanstack/react-query'
import dynamic from 'next/dynamic'
import { DashboardFeatureGate } from '@/components/dashboards/dashboard-feature-gate'
import { DashboardResource } from '@/components/dashboards/dashboard-resource'
import { EmptyState } from '@/components/empty-state/empty-state'
import { getDocumentIcon } from '@/components/icons/document-icons'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { isApiClientError, isNotFoundRead, readableData } from '@/lib/api/client/errors'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import type { MothershipTableViewContext } from '@/lib/api/contracts/mothership-resources'
import type { GetWorkflowResponseData } from '@/lib/api/contracts/workflows'
import type { FilePreviewSession } from '@/lib/mothership/request/session'
import { chatResourceLocation } from '@/lib/mothership/resources/location'
import type { MothershipResourceType } from '@/lib/mothership/resources/types'
import { workspaceResourcePath } from '@/lib/resources'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { getFileExtension, getMimeTypeFromExtension } from '@/lib/uploads/utils/file'
import type { PanelUrlStore } from '@/lib/url-state/panel-url-state'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  useInternalLinkTarget,
  useOpenResource,
} from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'
import {
  FileViewer,
  fileViewModeOptions,
  type PreviewMode,
  resolveFileCategory,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer'
import type { BrowserPanelOverlayController } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-panel-occlusion'
import { GenericResourceContent } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/generic-resource-content'
import { SearchResourceContent } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/search-resource-content'
import { SourcesResourceContent } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/sources-resource-content'
import { useEmbeddedWorkspaceFile } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/use-embedded-workspace-file'
import { RESOURCE_TAB_ICON_CLASS } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tab-controls'
import { reachableHost } from '@/app/workspace/[workspaceId]/home/components/resource-workspace-host'
import { hasRenderableFilePreviewContent } from '@/app/workspace/[workspaceId]/home/hooks/preview'
import type { MothershipResource } from '@/app/workspace/[workspaceId]/home/types'
import { Document } from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/document'
import { KnowledgeBase } from '@/app/workspace/[workspaceId]/knowledge/[id]/base'
import { LogDetailsContent } from '@/app/workspace/[workspaceId]/logs/components'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { Table } from '@/app/workspace/[workspaceId]/tables/[tableId]/table'
import { TestDetail, TestsFeatureGate } from '@/app/workspace/[workspaceId]/tests/components'
import { useFolders } from '@/hooks/queries/folders'
import { logKeys, useLogByExecutionId, useLogDetail } from '@/hooks/queries/logs'
import { useProjectFile } from '@/hooks/queries/projects'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'
import { tableKeys } from '@/hooks/queries/utils/table-keys'
import { workspaceFileListParams } from '@/hooks/queries/utils/workspace-file-keys'
import { workflowTestKeys } from '@/hooks/queries/workflow-tests'
import { useWorkflowDetailIntoList, useWorkflows, workflowKeys } from '@/hooks/queries/workflows'
import { useWorkspaceFileFolders } from '@/hooks/queries/workspace-file-folders'
import { useWorkspaceFileList } from '@/hooks/queries/workspace-files'
import { useWorkspaceHostContextQuery } from '@/hooks/queries/workspace-host'
import {
  createProjectFileContentSource,
  createWorkspaceFileContentSource,
} from '@/hooks/use-file-content-source'
import { useIntegrationAccess } from '@/hooks/use-integration-access'
import { useTableViewPinStore } from '@/stores/table/view-pin/store'

/**
 * Loaded on demand: the canvas, and the two desktop-only panels, whose xterm and native-view code
 * no web visitor needs.
 */
const Workflow = dynamic(() => import('@/app/workspace/[workspaceId]/w/[workflowId]/workflow'), {
  loading: () => WORKFLOW_LOADING,
})
const BrowserSession = dynamic(() =>
  import('@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-session').then(
    (m) => m.BrowserSession
  )
)
const TerminalSession = dynamic(() =>
  import('@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/terminal-session/terminal-session').then(
    (m) => m.TerminalSession
  )
)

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

interface ResourceContentProps {
  /** The resource's workspace; empty for a kind that renders without one. */
  workspaceId: string
  resource: MothershipResource
  /** Where the tab is inside its resource: a knowledge base's document. Empty for the resource. */
  subpath?: readonly string[]
  chatId?: string
  /** The desktop app's browser and terminal scope for this chat. */
  desktopScopeId: string
  /** Whether a live page or shell can add itself to the chat as context. */
  addsToChat?: boolean
  onSummarize: (message: string, filters: WorkspaceSearchFilters) => void
  onTableViewContextChange?: (tableId: string, context: MothershipTableViewContext) => void
  /** Registers the active browser's targeted renderer-overlay handshake. */
  onBrowserOverlayControllerChange?: (controller: BrowserPanelOverlayController | null) => void
  /** Opens a terminal tab from a blank browser tab's page; without it the page offers none. */
  onOpenTerminal?: () => void
  previewSession?: FilePreviewSession | null
  isAgentResponding?: boolean
  previewContextKey?: string
  /**
   * Whether this resource is on screen. The persistent panels (browser,
   * terminal) stand down document-wide observers while hidden, and a file gives
   * up Cmd/Ctrl+F while the panel is collapsed. Defaults to visible.
   */
  visible?: boolean
  /** Called once a log's read confirms it no longer exists, so the chat drops its tab. */
  onNotFound?: (resource: MothershipResource) => void
}

/** What every renderer receives: the panel's props plus the file stream state derived from them. */
interface ResourceRenderProps extends ResourceContentProps {
  subpath: readonly string[]
  visible: boolean
  fileStream: FileStreamProps
  reportTableView: (context: MothershipTableViewContext) => void
}

interface FileStreamProps {
  streamingContent?: string
  isAgentEditing: boolean
  streamIsIncremental: boolean
  streamOperation?: string
  disableStreamingAutoScroll: boolean
}

interface ResourceRenderer {
  /** Renders without a workspace: no workspace host is loaded around it. */
  unscoped?: true
  render: (props: ResourceRenderProps) => ReactNode
}

/**
 * How the panel shows each kind, in one place. Keyed by every resource type, so a new type fails
 * to compile until it says how it renders; a kind with no view of its own renders a card that
 * opens its page.
 */
const RESOURCE_RENDERERS: Record<MothershipResourceType, ResourceRenderer> = {
  search: {
    unscoped: true,
    render: ({ resource, onSummarize }) => (
      <SearchResourceContent resource={resource} onSummarize={onSummarize} />
    ),
  },
  sources: {
    unscoped: true,
    render: ({ resource, chatId }) => (
      <SourcesResourceContent resource={resource} chatId={chatId} />
    ),
  },
  generic: { unscoped: true, render: () => <GenericResourceContent /> },
  browser: {
    unscoped: true,
    render: ({
      desktopScopeId,
      visible,
      addsToChat,
      onBrowserOverlayControllerChange,
      onOpenTerminal,
    }) => (
      <BrowserSession
        scopeId={desktopScopeId}
        visible={visible}
        addsToChat={Boolean(addsToChat)}
        onOverlayControllerChange={onBrowserOverlayControllerChange}
        onOpenTerminal={onOpenTerminal}
      />
    ),
  },
  terminal: {
    unscoped: true,
    render: ({ desktopScopeId, visible, addsToChat }) => (
      <TerminalSession
        scopeId={desktopScopeId}
        visible={visible}
        addsToChat={Boolean(addsToChat)}
      />
    ),
  },
  table: {
    render: ({ workspaceId, resource, reportTableView }) => (
      <Table
        key={resource.id}
        workspaceId={workspaceId}
        tableId={resource.id}
        embedded
        initialViewId={resource.viewId}
        onViewContextChange={reportTableView}
      />
    ),
  },
  dashboard: {
    render: ({ workspaceId, resource }) => (
      <DashboardFeatureGate>
        <DashboardResource key={resource.id} workspaceId={workspaceId} />
      </DashboardFeatureGate>
    ),
  },
  test: {
    render: ({ workspaceId, resource }) => (
      <TestsFeatureGate>
        <TestDetail key={resource.id} workspaceId={workspaceId} name={resource.id} embedded />
      </TestsFeatureGate>
    ),
  },
  file: {
    render: ({ workspaceId, resource, previewSession, fileStream, previewContextKey, visible }) => (
      <EmbeddedFile
        key={resource.id}
        workspaceId={workspaceId}
        fileId={resource.id}
        filePath={resource.path}
        {...fileStream}
        streamingContent={
          previewSession?.fileId === resource.id ? fileStream.streamingContent : undefined
        }
        previewContextKey={previewContextKey}
        enableFind={visible}
      />
    ),
  },
  workflow: {
    render: ({ workspaceId, resource }) => (
      <EmbeddedWorkflow key={resource.id} workspaceId={workspaceId} workflowId={resource.id} />
    ),
  },
  knowledgebase: {
    render: ({ workspaceId, resource, subpath: [documentId] }) =>
      documentId ? (
        <Document
          key={documentId}
          workspaceId={workspaceId}
          knowledgeBaseId={resource.id}
          documentId={documentId}
          embedded
        />
      ) : (
        <KnowledgeBase
          key={resource.id}
          id={resource.id}
          knowledgeBaseName={resource.title}
          workspaceId={workspaceId}
          embedded
        />
      ),
  },
  folder: {
    render: ({ workspaceId, resource }) => (
      <EmbeddedFolder key={resource.id} workspaceId={workspaceId} folderId={resource.id} />
    ),
  },
  filefolder: {
    render: ({ workspaceId, resource }) => (
      <EmbeddedFileFolder key={resource.id} workspaceId={workspaceId} folderId={resource.id} />
    ),
  },
  log: {
    render: ({ workspaceId, resource, onNotFound }) => (
      <EmbeddedLog
        key={resource.id}
        workspaceId={workspaceId}
        logId={resource.id}
        executionId={resource.executionId}
        onNotFound={onNotFound ? () => onNotFound(resource) : undefined}
      />
    ),
  },
  integration: {
    render: ({ workspaceId, resource }) => (
      <IntegrationCard workspaceId={workspaceId} blockType={resource.id} />
    ),
  },
  task: {
    render: ({ workspaceId, resource }) => (
      <TaskCard workspaceId={workspaceId} chatId={resource.id} title={resource.title} />
    ),
  },
}

/** Whether a kind renders without a workspace (search, sources, the live desktop panels). */
export function rendersWithoutWorkspace(type: MothershipResourceType): boolean {
  return RESOURCE_RENDERERS[type].unscoped === true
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
export const ResourceContent = memo(function ResourceContent(props: ResourceContentProps) {
  const {
    workspaceId,
    resource,
    subpath = NO_SUBPATH,
    onTableViewContextChange,
    previewSession,
    isAgentResponding,
    previewContextKey,
    visible = true,
  } = props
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

  return RESOURCE_RENDERERS[resource.type].render({
    ...props,
    subpath,
    visible,
    reportTableView,
    fileStream: {
      streamingContent: textStreamingContent,
      isAgentEditing,
      streamIsIncremental,
      streamOperation: previewSession?.operation,
      disableStreamingAutoScroll,
    },
  })
})

const NO_SUBPATH: readonly string[] = []

interface ResourcePageTarget {
  /** The file's id once its record shows it has a Files page; a chat upload has none. */
  fileId?: string
  dashboardsEnabled: boolean
  testsEnabled: boolean
}

/** Whether the record has a page of its own to open, beyond the route table's say. */
function hasOwnPage(resource: MothershipResource, target: ResourcePageTarget): boolean {
  switch (resource.type) {
    case 'file':
      return target.fileId !== undefined
    case 'dashboard':
      return target.dashboardsEnabled
    case 'test':
      return target.testsEnabled
    default:
      return true
  }
}

interface ResourceOpenActionProps {
  workspaceId: string
  resource: MothershipResource
  /** The record's name as its tab shows it now, so a rename reaches the accessible name. */
  title: string
  /** Organization chat: offer Open only once the viewer can reach the record's workspace. */
  organizationId?: string
  /** Where the tab is inside its resource, and that location's query. */
  subpath: readonly string[]
  urlStore: PanelUrlStore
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

/**
 * The tab's one command: a real link to where the tab is now (the document, not just its knowledge
 * base) on its own page, so Cmd-click, middle-click and "Copy link" work. A new browser tab on the
 * web; in place in the desktop app.
 */
export function ResourceOpenAction({
  workspaceId,
  resource,
  title,
  organizationId,
  subpath,
  urlStore,
}: ResourceOpenActionProps) {
  const host = useWorkspaceHostContextQuery(organizationId ? workspaceId : '')
  // In an organization chat, only a workspace the viewer can reach is read: the others refuse.
  const reachable = !organizationId || reachableHost(host, workspaceId, organizationId) !== null
  const dashboardsEnabled = useFeatureFlag('dashboards')
  const testsEnabled = useFeatureFlag('workflow-tests')
  const query = useSyncExternalStore(urlStore.subscribe, urlStore.getSnapshot, urlStore.getSnapshot)
  const { file } = useEmbeddedWorkspaceFile(
    workspaceId,
    reachable && resource.type === 'file' ? resource.id : '',
    resource.type === 'file' ? resource.path : undefined
  )
  const { data: log } = useLogDetail(
    reachable && resource.type === 'log' && !resource.executionId ? resource.id : undefined,
    workspaceId
  )
  const notHere = useResourceNotHere(workspaceId, resource)
  const target = useInternalLinkTarget()
  const fileId = file && file.vfsNamespace !== 'uploads' ? file.id : undefined
  const location = chatResourceLocation(
    {
      type: resource.type,
      id: fileId ?? resource.id,
      executionId: resource.executionId ?? log?.executionId ?? undefined,
    },
    workspaceId
  )
  if (
    !location ||
    notHere ||
    !reachable ||
    !hasOwnPage(resource, { fileId, dashboardsEnabled, testsEnabled })
  )
    return null
  return (
    <TabStripAction
      href={workspaceResourcePath({ ...location, subpath, query })}
      target={target}
      aria-label={target ? `Open ${title} in new tab` : `Open ${title}`}
    >
      <ArrowUpRight className={RESOURCE_TAB_ICON_CLASS} />
    </TabStripAction>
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

  return <Workflow workspaceId={workspaceId} workflowId={workflowId} embedded />
}

/** Shown only while the workspace's workflow list is missing this workflow. */
function ResolveEmbeddedWorkflow({ workspaceId, workflowId }: EmbeddedWorkflowProps) {
  const canonicalQuery = useWorkflowDetailIntoList(workspaceId, workflowId)
  const canonical = readableData(canonicalQuery)
  const linkTarget = useInternalLinkTarget()

  if (canonicalQuery.isPending) return WORKFLOW_LOADING

  const loadError =
    canonicalQuery.isError && !isNotFoundRead(canonicalQuery) ? (
      <QueryLoadError query={canonicalQuery} fallback="Couldn't load workflow" />
    ) : null

  if (!canonical) return loadError ?? <EmptyState title='Workflow not found' inset='page' />

  const elsewhere =
    canonical.workspaceId && canonical.workspaceId !== workspaceId ? canonical.workspaceId : null
  const isOpening = canonical.workspaceId === workspaceId && !canonical.archivedAt

  return (
    <>
      {loadError}
      {elsewhere ? (
        <EmptyState
          title={canonical.name}
          inset='page'
          action={
            <ChipLink
              variant='primary'
              href={workspaceResourcePath({
                workspaceId: elsewhere,
                type: 'workflow',
                id: workflowId,
              })}
              target={linkTarget}
            >
              Open in its workspace
            </ChipLink>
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
  const viewOptions = isUpload ? null : fileViewModeOptions(file, { canEdit: hasEditRole })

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
  const openResource = useOpenResource()
  const folders = useFolders(workspaceId)
  const workflows = useWorkflows(workspaceId)
  const folderList = readableData(folders)
  const workflowList = readableData(workflows) ?? []

  const folder = folderList?.find((f) => f.id === folderId)
  const folderWorkflows = workflowList.filter((w) => w.folderId === folderId)

  if (folders.isPending || workflows.isPending) return <ResourceLoading label='Loading folder…' />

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
      <Section label={folder.name} size='sm' bleed empty='No workflows in this folder'>
        {folderWorkflows.map((w) => (
          <ActivityRow
            density='regular'
            key={w.id}
            leading={<WorkflowIcon />}
            title={w.name}
            onOpen={() => openResource({ workspaceId, type: 'workflow', id: w.id })}
          />
        ))}
      </Section>
    </div>
  )
}

const FILE_FOLDER_LIST_PARAMS = { sortBy: 'name', sortOrder: 'asc' } as const

/** A Files folder: its files by name, each opening in its own tab. */
function EmbeddedFileFolder({ workspaceId, folderId }: EmbeddedFolderProps) {
  const openResource = useOpenResource()
  const folders = useWorkspaceFileFolders(workspaceId)
  const files = useWorkspaceFileList(
    workspaceId,
    workspaceFileListParams({ ...FILE_FOLDER_LIST_PARAMS, folderId })
  )
  const folder = readableData(folders)?.find((f) => f.id === folderId)
  const fileList = readableData(files)?.files ?? []

  if (folders.isPending || files.isPending) return <ResourceLoading label='Loading folder…' />

  const loadErrors = (
    <>
      {folders.error && <QueryLoadError query={folders} fallback="Couldn't load folders" />}
      {files.error && <QueryLoadError query={files} fallback="Couldn't load files" />}
    </>
  )

  if (!folder) {
    return readableData(folders) ? <EmptyState title='Folder not found' inset='page' /> : loadErrors
  }

  return (
    <div className='flex h-full flex-col overflow-y-auto px-4 py-2.5 md:px-page-inline'>
      {loadErrors}
      <Section label={folder.name} size='sm' bleed empty='No files in this folder'>
        {fileList.map((file) => {
          const FileIcon = getDocumentIcon(file.type, file.name)
          return (
            <ActivityRow
              density='regular'
              key={file.id}
              leading={<FileIcon />}
              title={file.name}
              onOpen={() => openResource({ workspaceId, type: 'file', id: file.id })}
            />
          )
        })}
      </Section>
    </div>
  )
}

interface IntegrationCardProps {
  workspaceId: string
  blockType: string
}

/**
 * An integration's page is a settings surface, so the panel names it and links to it. One the
 * viewer's policy denies reads as not found; the page shows how to request a restricted one.
 */
function IntegrationCard({ workspaceId, blockType }: IntegrationCardProps) {
  const { getAccess, availabilityError, isAvailabilityFetching, refetchAvailability } =
    useIntegrationAccess(workspaceId)
  const linkTarget = useInternalLinkTarget()
  if (availabilityError) {
    return (
      <QueryLoadError
        query={{
          error: availabilityError,
          isFetching: isAvailabilityFetching,
          refetch: refetchAvailability,
        }}
        fallback="Couldn't check access"
      />
    )
  }
  const access = getAccess(blockType)
  if (access === undefined) return <ResourceLoading label='Loading integration…' />
  const integration = INTEGRATION_METADATA.find((candidate) => candidate.type === blockType)
  if (!integration || access === 'denied') {
    return <EmptyState title='Integration not found' inset='page' />
  }
  return (
    <EmptyState
      title={integration.name}
      inset='page'
      action={
        <ChipLink
          variant='primary'
          href={workspaceResourcePath({ workspaceId, type: 'integration', id: integration.slug })}
          target={linkTarget}
        >
          Open integration
        </ChipLink>
      }
    />
  )
}

interface TaskCardProps {
  workspaceId: string
  chatId: string
  title: string
}

/** Another chat cannot run inside this one's panel, so the panel names it and links to it. */
function TaskCard({ workspaceId, chatId, title }: TaskCardProps) {
  const linkTarget = useInternalLinkTarget()
  return (
    <EmptyState
      title={title || 'Chat'}
      inset='page'
      action={
        <ChipLink
          variant='primary'
          href={workspaceResourcePath({ workspaceId, type: 'task', id: chatId })}
          target={linkTarget}
        >
          Open chat
        </ChipLink>
      }
    />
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
