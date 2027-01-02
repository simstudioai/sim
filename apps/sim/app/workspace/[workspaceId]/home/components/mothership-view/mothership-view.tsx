'use client'

import {
  type ComponentProps,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { cn, tabStripTabId, toast } from '@sim/emcn'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import type { MothershipTableViewContext } from '@/lib/api/contracts/mothership-resources'
import type { FilePreviewSession } from '@/lib/mothership/request/session'
import {
  getChatResourceSelectionId,
  getChatResourceWorkspaceId,
} from '@/lib/mothership/resources/types'
import { openTerminalTab } from '@/lib/terminal/transport'
import { RESOURCE_MAX_CONTENT_GUTTER_CLASS } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  ChatPanelContent,
  ChatPanelControls,
} from '@/app/workspace/[workspaceId]/home/components/chat-panel-layout'
import { useMothershipResources } from '@/app/workspace/[workspaceId]/home/components/mothership-resources-context'
import type { BrowserPanelOverlayController } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-panel-occlusion'
import {
  createResourceHistory,
  type ResourceHistory,
  type ResourceHistoryEntry,
  resourceHistoryKey,
  ResourceLocationBar,
  ResourcePaneScope,
  useResourceHistoryEntries,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-pane'
import { getResourceConfig } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-registry'
import {
  ResourceUnavailable,
  ResourceWorkspaceHost,
} from '@/app/workspace/[workspaceId]/home/components/resource-workspace-host'
import { hasRenderableFilePreviewContent } from '@/app/workspace/[workspaceId]/home/hooks/preview'
import type {
  MothershipResource,
  MothershipResourceType,
} from '@/app/workspace/[workspaceId]/home/types'
import {
  EmbeddedProjectFile,
  rendersWithoutWorkspace,
  ResourceContent,
  ResourceOpenAction,
  ResourceTabs,
  resourceTabTitle,
  useResourceNameLookup,
} from './components'

/**
 * Panels that are kept mounted across resource switches rather than rebuilt.
 *
 * Both wrap live state the renderer does not own: a browser page is a native
 * view the main process positions from a measured rect, and each terminal is
 * an xterm fed from a pty whose scrollback has to be replayed to rebuild it.
 * Everything else re-renders from data that is already in memory and is cheap
 * to mount on demand.
 */
function isPersistentPanel(resource: MothershipResource): boolean {
  return resource.type === 'browser' || resource.type === 'terminal'
}

/**
 * The live panels to keep mounted, one per kind: every browser tab shares one
 * panel and every terminal tab shares one, each showing whichever of its tabs
 * is selected, so the first resource of a kind stands in for all of them.
 */
function persistentPanelResources(resources: MothershipResource[]): MothershipResource[] {
  const panels: MothershipResource[] = []
  const seen = new Set<MothershipResourceType>()
  for (const resource of resources) {
    if (!isPersistentPanel(resource) || seen.has(resource.type)) continue
    seen.add(resource.type)
    panels.push(resource)
  }
  return panels
}

/**
 * Whether the active resource should show the in-progress file stream.
 * The synthetic `streaming-file` tab always shows it; a real file tab only shows it
 * after a preview content event has arrived for that exact resource.
 */
function shouldShowStreamingFilePanel(
  previewSession: FilePreviewSession | null | undefined,
  active: MothershipResource | null
): boolean {
  if (!previewSession || !hasRenderableFilePreviewContent(previewSession) || !active) return false
  if (active.id === 'streaming-file') return true
  return active.type === 'file' && Boolean(active.id) && previewSession.fileId === active.id
}

interface MothershipViewProps {
  workspaceId?: string
  organizationId?: string
  allowBuildControls: boolean
  chatId?: string
  desktopScopeId: string
  onTableViewContextChange?: (tableId: string, context: MothershipTableViewContext) => void
  resources: MothershipResource[]
  activeResourceId: string | null
  activityResourceIds?: ReadonlySet<string>
  isCollapsed: boolean
  isFullscreen: boolean
  onToggleFullscreen?: () => void
  onClose: () => void
  previewSession?: FilePreviewSession | null
  isAgentResponding?: boolean
  onSummarize: (message: string, filters: WorkspaceSearchFilters) => void
  /** Claims the current resource selection after direct panel interaction. */
  onUserInteraction?: () => void
  /** Something the conversation needs answered, shown under the tabs while the panel hides it. */
  notice?: ReactNode
}

export const MothershipView = memo(function MothershipView({
  workspaceId,
  organizationId,
  allowBuildControls,
  chatId,
  desktopScopeId,
  resources,
  onTableViewContextChange,
  activeResourceId,
  activityResourceIds,
  isCollapsed,
  isFullscreen,
  onToggleFullscreen,
  onClose,
  previewSession,
  isAgentResponding,
  onSummarize,
  onUserInteraction,
  notice,
}: MothershipViewProps) {
  const active = resources.find((r) => getChatResourceSelectionId(r) === activeResourceId) ?? null
  const activeWorkspaceId = active ? getChatResourceWorkspaceId(active, workspaceId) : workspaceId
  const browserOverlayControllerRef = useRef<BrowserPanelOverlayController | null>(null)
  const { removeResource, selectResource } = useMothershipResources()
  const [history] = useState(createResourceHistory)
  const activeTab = active ? resourceHistoryKey(active) : ''
  const nameLookup = useResourceNameLookup(workspaceId, resources)
  const entries = useResourceHistoryEntries(history, activeTab)
  const current = entries[entries.length - 1]
  const stripId = useId()
  const panelId = `${stripId}-panel`

  useEffect(() => {
    history.retain(new Set(resources.map(resourceHistoryKey)))
  }, [history, resources])

  const guardLeave = useCallback(
    (leave: () => void) => history.guardLeave(activeTab, leave),
    [history, activeTab]
  )

  const openTerminal = useCallback(() => {
    void openTerminalTab(desktopScopeId, selectResource).catch(() =>
      toast.error("Couldn't open terminal")
    )
  }, [desktopScopeId, selectResource])

  const registerBrowserOverlayController = useCallback(
    (controller: BrowserPanelOverlayController | null) => {
      browserOverlayControllerRef.current = controller
    },
    []
  )

  const requestAddResourceOpen = useCallback(
    (open: () => void) => {
      const controller = browserOverlayControllerRef.current
      if (active?.type !== 'browser' || !controller) {
        open()
        return
      }
      let didOpen = false
      const openOnce = () => {
        if (didOpen) return
        didOpen = true
        open()
      }
      void controller.requestOverlay('resources', openOnce).then(openOnce, openOnce)
    },
    [active?.type]
  )

  const closeAddResource = useCallback(() => {
    return browserOverlayControllerRef.current?.closeOverlay('resources') ?? Promise.resolve()
  }, [])

  const persistentResources = persistentPanelResources(resources)

  const previewForActive =
    previewSession && active && shouldShowStreamingFilePanel(previewSession, active)
      ? previewSession
      : undefined

  return (
    <ChatPanelContent
      collapsed={isCollapsed}
      fullscreen={isFullscreen}
      onInteraction={onUserInteraction}
    >
      <div className='flex min-h-0 flex-1 flex-col'>
        <ResourceTabs
          organizationId={organizationId}
          allowBuildControls={allowBuildControls}
          workspaceId={workspaceId}
          desktopScopeId={desktopScopeId}
          chatId={chatId}
          resources={resources}
          activeId={active ? getChatResourceSelectionId(active) : null}
          activityIds={activityResourceIds}
          idPrefix={stripId}
          panelId={panelId}
          guardLeave={guardLeave}
          actions={
            active && activeWorkspaceId
              ? (title) => (
                  <ResourceOpenAction
                    workspaceId={activeWorkspaceId}
                    resource={active}
                    title={title}
                    organizationId={organizationId}
                    subpath={current.subpath}
                    urlStore={current.urlStore}
                  />
                )
              : undefined
          }
          onRequestAddResourceOpen={requestAddResourceOpen}
          onAddResourceClose={closeAddResource}
          panelControls={
            <ChatPanelControls
              fullscreen={isFullscreen}
              // Full screen has nothing to show on an empty panel but the empty line.
              onToggleFullscreen={active ? onToggleFullscreen : undefined}
              onClose={onClose}
            />
          }
        />
        {notice}
        {active && (
          <ResourceLocationBar
            history={history}
            tab={activeTab}
            entries={entries}
            resourceTitle={resourceTabTitle(active, nameLookup)}
          />
        )}
        <div
          id={panelId}
          role={active ? 'tabpanel' : undefined}
          aria-labelledby={
            active ? tabStripTabId(stripId, getChatResourceSelectionId(active)) : undefined
          }
          className={cn(
            'relative min-h-0 flex-1 overflow-hidden',
            RESOURCE_MAX_CONTENT_GUTTER_CLASS
          )}
        >
          {/*
              The browser and terminal panels stay mounted while another
              resource is showing. Both are backed by state the renderer
              cannot cheaply rebuild — a live native view positioned from a
              measured rect, and xterm instances whose scrollback is replayed
              from the main process — so tearing them down on every tab switch
              is what made switching back blank out and stall. `hidden`
              collapses them to 0x0, which each panel already reads as "not on
              screen": the browser reports no bounds and its native view hides
              itself, and the terminals stop being measured.
            */}
          {persistentResources.map((resource) => {
            const panelVisible = active?.type === resource.type
            return (
              <div
                key={`${desktopScopeId}:${resource.type}`}
                className={cn('absolute inset-0', !panelVisible && 'hidden')}
              >
                {/*
                  A hidden persistent panel can otherwise only INFER it is off
                  screen by measuring itself, which is enough to pause xterm and
                  hide the native view but not to switch off document-wide
                  observers the panel installs. The explicit flag lets it stand
                  those down while hidden.
                */}
                <ScopedResourceContent
                  workspaceId={resource.workspaceId ?? workspaceId}
                  organizationId={organizationId}
                  desktopScopeId={desktopScopeId}
                  resource={resource}
                  onSummarize={onSummarize}
                  visible={panelVisible}
                  onBrowserOverlayControllerChange={registerBrowserOverlayController}
                  // A blank browser tab offers a terminal only where the strip's + does.
                  onOpenTerminal={allowBuildControls ? openTerminal : undefined}
                />
              </div>
            )
          })}
          {active && !isPersistentPanel(active) && (
            <ScopedResourceContent
              workspaceId={activeWorkspaceId}
              organizationId={organizationId}
              chatId={chatId}
              desktopScopeId={desktopScopeId}
              resource={active}
              history={history}
              entry={current}
              openResources={resources}
              onSummarize={onSummarize}
              onTableViewContextChange={onTableViewContextChange}
              previewSession={previewForActive}
              isAgentResponding={isAgentResponding}
              previewContextKey={chatId}
              visible={!isCollapsed}
              onNotFound={removeResource}
            />
          )}
          {!active && <EmptyState title='No resource open' inset='panel' />}
        </div>
      </div>
    </ChatPanelContent>
  )
})

const NO_RESOURCES: readonly MothershipResource[] = []

type ScopedResourceContentProps = Omit<
  ComponentProps<typeof ResourceContent>,
  'workspaceId' | 'subpath' | 'addsToChat'
> & {
  workspaceId?: string
  organizationId?: string
  /** The tab's history and current location; the kept-mounted desktop panels have none. */
  history?: ResourceHistory
  entry?: ResourceHistoryEntry
  openResources?: readonly MothershipResource[]
}

/**
 * Renders a resource in its scope. Kinds that need no workspace render as they are; project files
 * read through their project; everything else renders under the resource's workspace, loaded as its
 * host in organization chat, inside the pane that keeps its links in the panel. Organization chat's
 * composer takes no added context, so a live page or shell there offers none. Memoized so the
 * kept-mounted browser and terminal skip the panel's re-renders.
 */
const ScopedResourceContent = memo(function ScopedResourceContent({
  workspaceId,
  organizationId,
  history,
  entry,
  openResources = NO_RESOURCES,
  ...props
}: ScopedResourceContentProps) {
  const { resource, visible = true } = props
  if (rendersWithoutWorkspace(resource.type))
    return <ResourceContent {...props} workspaceId='' addsToChat={!organizationId} />
  if (resource.type === 'file' && resource.owner?.entityType === 'project')
    return (
      <EmbeddedProjectFile
        projectId={resource.owner.entityId}
        fileId={resource.id}
        enableFind={visible}
      />
    )
  if (!workspaceId) return <ResourceUnavailable noun={getResourceConfig(resource.type).noun} />
  const content = (
    <ResourceContent
      key={entry?.key}
      {...props}
      workspaceId={workspaceId}
      subpath={entry?.subpath}
    />
  )
  const inPane =
    history && entry ? (
      <ResourcePaneScope
        history={history}
        resource={resource}
        openResources={openResources}
        workspaceId={workspaceId}
        entry={entry}
      >
        {content}
      </ResourcePaneScope>
    ) : (
      content
    )
  if (!organizationId) return inPane
  return (
    <ResourceWorkspaceHost
      workspaceId={workspaceId}
      organizationId={organizationId}
      workflowId={resource.type === 'workflow' ? resource.id : undefined}
      isFileViewer={resource.type === 'file'}
      noun={getResourceConfig(resource.type).noun}
    >
      {inPane}
    </ResourceWorkspaceHost>
  )
})
