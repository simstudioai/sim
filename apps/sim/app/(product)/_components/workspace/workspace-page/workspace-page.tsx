'use client'

import { createContext, type ReactNode, useContext, useMemo } from 'react'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import type { IconName } from '@sim/emcn/icon'
import { useCompactViewport } from '@sim/emcn/layout/use-compact-viewport'
import { FailureNotice } from '@sim/emcn/status'
import { DestinationTabs } from '@sim/emcn-platform/destination-tabs'
import { PageColumn, PageOverflow } from '@sim/emcn-platform/page-column'
import { notFound, useRouter, useSearchParams } from 'next/navigation'
import { workspacePath } from '@/lib/navigation/paths'
import { DirectoryHeading } from '@/app/(product)/_components/resource-directory/resource-directory'
import styles from '@/app/(product)/_components/workspace/workspace-page/workspace-page.module.css'
import type { WorkspaceRead } from '@/app/(product)/_components/workspace/workspace-session/model'
import {
  useScrollMemory,
  useWorkspaceDataMode,
} from '@/app/(product)/_components/workspace/workspace-session/workspace-session'
import { useLiveWorkspace } from '@/app/(product)/_lib/data/workspace-summary'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import type { TabWorkspace } from '@/app/(product)/_lib/shared/workspace-records'
import { type WorkspaceTab, workspaceTabs } from '@/app/(product)/_lib/workspace-navigation'

const READY: WorkspaceRead = { status: 'ready' }

/** The query string a page's own links carry. */
interface PageSearch {
  get(key: string): string | null
  toString(): string
}

/** How a workspace page opens another of the workspace's pages or records. */
interface WorkspaceNavigation {
  push: (href: string) => void
  search: PageSearch
}

const Embedded = createContext<{ navigation?: WorkspaceNavigation } | null>(null)

interface EmbeddedWorkspacePagesProps {
  /** Where the pages navigate instead of the window; without it their links leave the chat. */
  navigation?: WorkspaceNavigation
  children: ReactNode
}

/**
 * Renders the workspace pages inside it as a chat panel tab shows them: each page's controls and
 * content, without the workspace's heading and tabs, bounded to the tab so its content scrolls
 * itself. A workspace the viewer cannot open reads as a failure there instead of not found.
 */
export function EmbeddedWorkspacePages({ navigation, children }: EmbeddedWorkspacePagesProps) {
  const value = useMemo(() => ({ navigation }), [navigation])
  return <Embedded.Provider value={value}>{children}</Embedded.Provider>
}

/**
 * Whether this page shows in a chat panel tab, where it must not navigate the chat away: a missing
 * record shows its notice in the tab instead of sending the reader to its list.
 */
export function useEmbeddedWorkspacePage() {
  return useContext(Embedded) !== null
}

/**
 * Whether this page shows in a launcher's page tab, which navigates in place and whose own Back
 * steps out of a record, so the record draws no Back of its own.
 */
export function useWorkspacePageTab() {
  return useContext(Embedded)?.navigation !== undefined
}

/**
 * Where a page goes when it opens another page or record, and the query string its links keep. A
 * route pushes the window's URL; a page in a chat panel tab that navigates in place shows the
 * destination in that tab, with the tab's own query string.
 */
export function useWorkspaceNavigation(): WorkspaceNavigation {
  const router = useRouter()
  const search = useSearchParams()
  const navigation = useContext(Embedded)?.navigation
  const route = useMemo<WorkspaceNavigation>(
    () => ({ push: (href) => router.push(href), search }),
    [router, search]
  )
  return navigation ?? route
}

interface WorkspacePageProps {
  /** The workspace the heading names; a live page passes what `useLiveWorkspace` read. */
  workspace: { id: string; name: string; description?: string }
  current: WorkspaceTab
  /** The tab's control bar, directly beneath the tabs. */
  controls?: ReactNode
  /** The tab's read; anything but ready replaces the content, never the chrome. */
  read?: WorkspaceRead
  /**
   * `page` scrolls with the shell. `fill` bounds the content to the space below the controls, in
   * the column, for a view that scrolls itself; `canvas` does the same across the pane's full
   * width, for a working surface such as a table grid or the workflow canvas.
   */
  layout?: 'page' | 'fill' | 'canvas'
  /**
   * The content is a `bounded` DataTable whose toolbar is the tab's control bar: it follows the tabs
   * at the control bar's gap rather than a section's, and the page holds still while the table
   * scrolls its own rows.
   */
  table?: boolean
  /** The tab's content; a tab whose sections are still to come has none. */
  children?: ReactNode
}

/**
 * A workspace tab: the workspace's name and description, its pages as tabs, the tab's controls and
 * its content. It shares the Integrations heading, tab row and control geometry.
 */
export function WorkspacePage({
  workspace,
  current,
  controls,
  read = READY,
  layout = 'page',
  table,
  children,
}: WorkspacePageProps) {
  const hrefFor = usePlatformHref()
  const scrollMemory = useScrollMemory<HTMLElement>()
  const tableScrollMemory = useScrollMemory<HTMLDivElement>({ ready: read.status === 'ready' })
  const embedded = useEmbeddedWorkspacePage()
  const destinations = workspaceTabs(useWorkspaceDataMode()).map((tab) => ({
    section: tab.section,
    label: tab.label,
    href: hrefFor(workspacePath(workspace.id, tab.section)),
  }))
  const heading = <DirectoryHeading title={workspace.name} description={workspace.description} />
  const toolbar = (
    <div className={styles.toolbar}>
      <DestinationTabs
        label={`${workspace.name} pages`}
        destinations={destinations}
        currentHref={destinations.find((tab) => tab.section === current)?.href ?? ''}
      />
      {controls}
    </div>
  )
  const content =
    read.status === 'error' ? (
      <FailureNotice message={read.message} retrying={read.retrying} onRetry={read.onRetry} />
    ) : (
      read.status === 'ready' && children
    )
  if (embedded)
    return (
      <div className={styles.embedded}>
        {controls && <div className={styles.embeddedControls}>{controls}</div>}
        <div
          className={
            layout === 'canvas'
              ? styles.embeddedContent
              : `${styles.embeddedContent} ${layout === 'page' ? styles.embeddedScroll : styles.embeddedInset}`
          }
        >
          {content}
        </div>
      </div>
    )
  if (layout === 'canvas')
    return (
      <main className={styles.canvasPage}>
        <PageColumn>
          <div className={styles.canvasChrome}>
            {heading}
            {toolbar}
          </div>
        </PageColumn>
        <div className={styles.canvasContent}>{content}</div>
      </main>
    )
  if (layout === 'fill' || table)
    return (
      <PageColumn>
        <main className={styles.page} data-bounded=''>
          {heading}
          <div className={styles.body} data-table={table ? '' : undefined}>
            {toolbar}
            <div ref={table ? tableScrollMemory : undefined} className={styles.fillContent}>
              {content}
            </div>
          </div>
        </main>
      </PageColumn>
    )
  return (
    <PageColumn>
      <main ref={scrollMemory} className={styles.page}>
        {heading}
        <div className={styles.body} data-table={table ? '' : undefined}>
          {toolbar}
          {content}
        </div>
      </main>
    </PageColumn>
  )
}

interface RecordButtonProps {
  label: string
  icon: IconName
  destructive?: boolean
  selected?: boolean
  disabled?: boolean
  /** Why it cannot be used now, such as a lock, shown on hover. */
  disabledReason?: string
  onClick: () => void
}

/** A record's command: its icon and name, or its icon alone in a chat panel tab and on a phone. */
export function RecordButton({
  label,
  icon,
  destructive,
  selected,
  disabled,
  disabledReason,
  onClick,
}: RecordButtonProps) {
  const compactViewport = useCompactViewport()
  const embedded = useEmbeddedWorkspacePage()
  const variant = destructive ? 'destructive' : 'default'
  return embedded || compactViewport ? (
    <Button
      iconLeft={icon}
      variant={variant}
      selected={selected}
      disabled={disabled}
      disabledReason={disabledReason}
      label={label}
      onClick={onClick}
    />
  ) : (
    <Button
      iconLeft={icon}
      variant={variant}
      selected={selected}
      disabled={disabled}
      disabledReason={disabledReason}
      onClick={onClick}
    >
      {label}
    </Button>
  )
}

interface WorkspaceRecordPageProps {
  /** Where the record sits, its `Breadcrumbs`, on the line a tab's heading takes. */
  trail: ReactNode
  /**
   * The commands on the record itself, such as its name, who it reaches and its removal: `RecordButton`s
   * at the end of the trail's line, as a details page's subject keeps its own, a destructive one last.
   */
  actions?: ReactNode
  /**
   * The record's control bar beneath its trail: its search and chips, then every control and action
   * on the right. A folder's list brings its own toolbar there and passes none, and so does a
   * workflow, whose commands all stand on the trail's line.
   */
  controls: ReactNode
  /**
   * The record's read; anything but ready replaces the content, never the trail or the controls,
   * which cannot be used until there is a record for them to act on.
   */
  read?: WorkspaceRead
  /**
   * The page never scrolls: `fill` bounds the content to the column below the controls, for a view
   * that scrolls itself, and `canvas` does the same across the pane's full width, for a working
   * surface such as a table grid or the workflow canvas.
   */
  layout: 'fill' | 'canvas'
  children: ReactNode
}

/**
 * A workspace record (a table, a knowledge base, a document, a file, a folder, a workflow) opened
 * from its list (docs/platform-brief.md L405–407): its trail at page-y where a details page's Back
 * sits, `--gap-block` above its controls as Back is above what follows it, then the record filling
 * the rest of the window. Only the record's own view scrolls, so the trail and controls hold their
 * place, and they are there from the first paint, so nothing moves as the record arrives.
 */
export function WorkspaceRecordPage({
  trail,
  actions,
  controls,
  read = READY,
  layout,
  children,
}: WorkspaceRecordPageProps) {
  const embedded = useEmbeddedWorkspacePage()
  const ready = read.status === 'ready'
  const scrollMemory = useScrollMemory<HTMLDivElement>({ ready })
  const location = (
    <PageOverflow>
      <div className={styles.location}>
        <div className={styles.trail}>{trail}</div>
        {actions && <div className={styles.recordActions}>{actions}</div>}
      </div>
    </PageOverflow>
  )
  const bar = controls && (
    <div className={styles.controls} inert={!ready}>
      {controls}
    </div>
  )
  const content =
    read.status === 'error' ? (
      <FailureNotice message={read.message} retrying={read.retrying} onRetry={read.onRetry} />
    ) : (
      ready && children
    )
  if (embedded)
    return (
      <div className={styles.embedded}>
        <div className={styles.embeddedControls}>
          {location}
          {bar}
        </div>
        <div
          className={
            layout === 'canvas'
              ? styles.embeddedContent
              : `${styles.embeddedContent} ${styles.embeddedInset}`
          }
        >
          {content}
        </div>
      </div>
    )
  if (layout === 'canvas')
    return (
      <main className={styles.canvasPage}>
        <PageColumn>
          <div className={styles.canvasChrome}>
            {location}
            {bar}
          </div>
        </PageColumn>
        <div className={styles.canvasContent}>{content}</div>
      </main>
    )
  return (
    <PageColumn>
      <main className={styles.page} data-bounded=''>
        {location}
        <div className={styles.record}>
          {bar}
          <div ref={scrollMemory} className={styles.fillContent}>
            {content}
          </div>
        </div>
      </main>
    </PageColumn>
  )
}

interface LiveWorkspacePageProps extends Omit<WorkspacePageProps, 'workspace'> {
  workspaceId: string
}

/**
 * A tab built on live data: the heading comes from the viewer's workspaces, and a workspace they
 * cannot open answers as not found. The page's own read takes over once the workspace is known.
 */
export function LiveWorkspacePage({
  workspaceId,
  current,
  controls,
  read,
  layout,
  table,
  children,
}: LiveWorkspacePageProps) {
  const live = useLiveWorkspace(workspaceId)
  const embedded = useEmbeddedWorkspacePage()
  if (live.missing && !embedded) notFound()
  const workspaceRead: WorkspaceRead = live.missing
    ? { status: 'error', message: 'You do not have access to this workspace.', onRetry: live.retry }
    : live.status === 'error'
      ? { status: 'error', message: 'This workspace could not be loaded.', onRetry: live.retry }
      : live.status === 'pending'
        ? { status: 'pending' }
        : (read ?? READY)
  return (
    <WorkspacePage
      workspace={live.workspace ?? { id: workspaceId, name: '' }}
      current={current}
      controls={controls}
      read={workspaceRead}
      layout={layout}
      table={table}
    >
      {children}
    </WorkspacePage>
  )
}

interface WorkspaceTabPageProps extends Omit<WorkspacePageProps, 'workspace'> {
  workspace: TabWorkspace
}

/** A tab that serves both modes: example data names its workspace, a live page reads the name. */
export function WorkspaceTabPage({
  workspace,
  current,
  controls,
  read,
  layout,
  table,
  children,
}: WorkspaceTabPageProps) {
  return 'live' in workspace ? (
    <LiveWorkspacePage
      workspaceId={workspace.id}
      current={current}
      controls={controls}
      read={read}
      layout={layout}
      table={table}
    >
      {children}
    </LiveWorkspacePage>
  ) : (
    <WorkspacePage
      workspace={workspace}
      current={current}
      controls={controls}
      read={read}
      layout={layout}
      table={table}
    >
      {children}
    </WorkspacePage>
  )
}

interface WorkspaceEmptyProps {
  title: string
  description?: string
  /** A destination, such as New chat, or an in-place reset, such as Clear filters. */
  action?: { label: string; href: string } | { label: string; onClick: () => void }
}

/** An empty tab, centered in the space beneath its controls. */
export function WorkspaceEmpty({ title, description, action }: WorkspaceEmptyProps) {
  return (
    <div className={styles.empty}>
      <EmptyState
        title={title}
        description={description}
        action={
          action &&
          ('href' in action ? (
            <Button variant='outline' href={action.href}>
              {action.label}
            </Button>
          ) : (
            <Button variant='outline' onClick={action.onClick}>
              {action.label}
            </Button>
          ))
        }
      />
    </div>
  )
}
