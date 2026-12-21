'use client'

import { type ComponentProps, createContext, type ReactNode, useContext, useMemo } from 'react'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { Icon } from '@sim/emcn/icon'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { FailureNotice } from '@sim/emcn/status'
import { DestinationTabs } from '@sim/emcn-platform/destination-tabs'
import { PageColumn } from '@sim/emcn-platform/page-column'
import { notFound, useRouter, useSearchParams } from 'next/navigation'
import { workspacePath } from '@/lib/navigation/paths'
import {
  DirectoryBack,
  type DirectoryBackDrop,
  DirectoryHeading,
  DirectorySubject,
} from '@/app/(product)/_components/resource-directory/resource-directory'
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
   * The content is a DataTable whose toolbar is the tab's control bar, so it follows the tabs at the
   * control bar's gap rather than a section's.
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
  if (layout === 'fill')
    return (
      <PageColumn>
        <main className={styles.page} data-bounded=''>
          {heading}
          <div className={styles.body} data-table={table ? '' : undefined}>
            {toolbar}
            <div className={styles.fillContent}>{content}</div>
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

interface WorkspaceRecordPageProps {
  /**
   * Where Back goes, the list or folder holding the record, and what runs first, such as asking
   * before unsaved changes are lost. A chat panel tab draws no Back.
   */
  back: Extract<ComponentProps<typeof DirectoryBack>, { href: string }>
  /** The record as a read-only `DirectorySubject`, its actions on the right. */
  subject: ReactNode
  /**
   * The record's control bar, beneath the subject: filters, sort and the content's own actions.
   * Content that is a DataTable brings its own toolbar as the control bar and passes none.
   */
  controls: ReactNode
  /** The record's read; the subject, controls and content paint together once it is ready. */
  read: WorkspaceRead
  /**
   * `page` scrolls with the shell. `fill` bounds the content to the space below the controls, in
   * the column; `canvas` does the same across the pane's full width, for a working surface such as
   * a table grid.
   */
  layout: 'page' | 'fill' | 'canvas'
  children: ReactNode
}

/**
 * A workspace record (a table, a knowledge base, a document, a folder) as a details page, as Connect's are
 * (docs/platform-brief.md L405–407): Back at page-y where a tab's heading sits, so nothing above
 * the content moves between a list and its record, then the record's subject row and its control
 * bar, `--gap-block` apart, then its content. The subject, controls and content paint together
 * when the read settles, so the controls never shift down under a late subject.
 */
export function WorkspaceRecordPage({
  back,
  subject,
  controls,
  read,
  layout,
  children,
}: WorkspaceRecordPageProps) {
  const scrollMemory = useScrollMemory<HTMLElement>()
  const embedded = useEmbeddedWorkspacePage()
  const ready = read.status === 'ready'
  const content =
    read.status === 'error' ? (
      <FailureNotice message={read.message} retrying={read.retrying} onRetry={read.onRetry} />
    ) : (
      ready && children
    )
  if (embedded)
    return (
      <div className={styles.embedded}>
        {ready && (
          <div className={styles.embeddedControls}>
            {subject}
            {controls}
          </div>
        )}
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
  const chrome = (
    <>
      <DirectoryBack href={back.href} onNavigate={back.onNavigate} drop={back.drop} />
      {ready && subject}
      {ready && controls}
    </>
  )
  if (layout === 'canvas')
    return (
      <main className={styles.canvasPage}>
        <PageColumn>
          <div className={styles.canvasChrome}>{chrome}</div>
        </PageColumn>
        <div className={styles.canvasContent}>{content}</div>
      </main>
    )
  if (layout === 'fill')
    return (
      <PageColumn>
        <main className={styles.page} data-bounded=''>
          {chrome}
          <div className={styles.fillContent}>{content}</div>
        </main>
      </PageColumn>
    )
  return (
    <PageColumn>
      <main ref={scrollMemory} className={styles.page}>
        {chrome}
        {content}
      </main>
    </PageColumn>
  )
}

interface WorkspaceFolderPageProps {
  /** The open folder, with its commands (Rename, Delete, Copy ID, Pin) for its "…" menu. */
  folder: { name: string; actions: readonly MenuAction[] }
  /** What the folder holds, such as `2 folders · 5 tables`, under its name. */
  detail: string
  /** Where Back goes, the folder's parent, and the drop that moves dragged rows up into it. */
  back: { href: string; drop: DirectoryBackDrop | undefined }
  read: WorkspaceRead
  /** The folder's list, a DataTable whose toolbar is its control bar. */
  children: ReactNode
}

/**
 * An open folder of a workspace list as a record (docs/platform-brief.md L405–407): Back to its
 * parent, the folder as the subject row with its count and "…" menu, then its list, so a folder
 * and a record open from it share one frame and no control bar carries a breadcrumb trail.
 */
export function WorkspaceFolderPage({
  folder,
  detail,
  back,
  read,
  children,
}: WorkspaceFolderPageProps) {
  return (
    <WorkspaceRecordPage
      back={back}
      subject={
        <DirectorySubject
          leading={<Icon name='I100' />}
          title={folder.name}
          detail={detail}
          actions={
            folder.actions.length > 0 && (
              <Menu
                label='Folder options'
                icon='I108'
                triggerSize='default'
                actions={folder.actions}
              />
            )
          }
        />
      }
      controls={null}
      read={read}
      layout='page'
    >
      {children}
    </WorkspaceRecordPage>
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
