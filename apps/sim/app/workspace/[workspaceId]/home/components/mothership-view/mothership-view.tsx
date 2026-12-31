'use client'

import { type ComponentProps, memo, type ReactNode, useCallback, useRef } from 'react'
import { cn, toast } from '@sim/emcn'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import type { MothershipTableViewContext } from '@/lib/api/contracts/mothership-resources'
import type { FilePreviewSession } from '@/lib/mothership/request/session'
import {
  getChatResourceSelectionId,
  getChatResourceWorkspaceId,
} from '@/lib/mothership/resources/types'
import { openTerminalTab } from '@/lib/terminal/transport'
import {
  ChatPanelContent,
  ChatPanelControls,
} from '@/app/workspace/[workspaceId]/home/components/chat-panel-layout'
import { useMothershipResources } from '@/app/workspace/[workspaceId]/home/components/mothership-resources-context'
import type { BrowserPanelOverlayController } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-panel-occlusion'
import { BrowserSession } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-session'
import { GenericResourceContent } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/generic-resource-content'
import { SearchResourceContent } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/search-resource-content'
import { SourcesResourceContent } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/sources-resource-content'
import { TerminalSession } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/terminal-session/terminal-session'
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
  ResourceContent,
  ResourceOpenAction,
  ResourceTabs,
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
  allowBuildControls?: boolean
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
  className?: string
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
  className,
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
  // A blank browser tab offers a terminal only where the strip's + does.
  const canOpenTabs = allowBuildControls ?? !organizationId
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
      // The native page follows every width the panel passes through, so animating a
      // collapse would squeeze it down to a sliver and leave it laid out that way while hidden.
      className={cn(className, active?.type === 'browser' && 'transition-none!')}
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
          actions={
            active && activeWorkspaceId
              ? (title) => (
                  <ResourceOpenAction
                    workspaceId={activeWorkspaceId}
                    resource={active}
                    title={title}
                    organizationId={organizationId}
                  />
                )
              : undefined
          }
          onRequestAddResourceOpen={requestAddResourceOpen}
          onAddResourceClose={closeAddResource}
          panelControls={
            <ChatPanelControls
              fullscreen={isFullscreen}
              onToggleFullscreen={onToggleFullscreen}
              onClose={onClose}
            />
          }
        />
        {notice}
        <div className='relative min-h-0 flex-1 overflow-hidden'>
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
                  onOpenTerminal={canOpenTabs ? openTerminal : undefined}
                />
              </div>
            )
          })}
          {active?.type === 'sources' && (
            <SourcesResourceContent resource={active} chatId={chatId} />
          )}
          {active && active.type !== 'sources' && !isPersistentPanel(active) && (
            <ScopedResourceContent
              workspaceId={activeWorkspaceId}
              organizationId={organizationId}
              desktopScopeId={desktopScopeId}
              resource={active}
              onSummarize={onSummarize}
              onTableViewContextChange={onTableViewContextChange}
              previewSession={previewForActive}
              isAgentResponding={isAgentResponding}
              previewContextKey={chatId}
              visible={!isCollapsed}
              onNotFound={removeResource}
            />
          )}
          {!active && <EmptyState title='No resource open' inset='page' />}
        </div>
      </div>
    </ChatPanelContent>
  )
})

function ScopedResourceContent({
  workspaceId,
  organizationId,
  onSummarize,
  ...props
}: Omit<ComponentProps<typeof ResourceContent>, 'workspaceId'> & {
  workspaceId?: string
  organizationId?: string
  onSummarize: (message: string, filters: WorkspaceSearchFilters) => void
}) {
  if (props.resource.type === 'search')
    return <SearchResourceContent resource={props.resource} onSummarize={onSummarize} />
  if (props.resource.type === 'file' && props.resource.owner?.entityType === 'project')
    return (
      <EmbeddedProjectFile
        projectId={props.resource.owner.entityId}
        fileId={props.resource.id}
        enableFind={props.visible ?? true}
      />
    )
  if (!workspaceId) {
    if (props.resource.type === 'generic') return <GenericResourceContent />
    // Organization chat's composer takes no added context, so a live page or shell offers none.
    if (props.resource.type === 'browser')
      return (
        <BrowserSession
          scopeId={props.desktopScopeId}
          visible={props.visible ?? true}
          addsToChat={!organizationId}
          onOverlayControllerChange={props.onBrowserOverlayControllerChange}
          onOpenTerminal={props.onOpenTerminal}
        />
      )
    if (props.resource.type === 'terminal')
      return (
        <TerminalSession
          scopeId={props.desktopScopeId}
          visible={props.visible ?? true}
          addsToChat={!organizationId}
        />
      )
    return <ResourceUnavailable noun={getResourceConfig(props.resource.type).noun} />
  }
  if (!organizationId) return <ResourceContent workspaceId={workspaceId} {...props} />
  return (
    <ResourceWorkspaceHost
      workspaceId={workspaceId}
      organizationId={organizationId}
      workflowId={props.resource.type === 'workflow' ? props.resource.id : undefined}
      isFileViewer={props.resource.type === 'file'}
      noun={getResourceConfig(props.resource.type).noun}
    >
      <ResourceContent workspaceId={workspaceId} {...props} />
    </ResourceWorkspaceHost>
  )
}
