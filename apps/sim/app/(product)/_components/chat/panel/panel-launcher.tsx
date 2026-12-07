'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { Icon, type IconName } from '@sim/emcn/icon'
import { ScrollArea } from '@sim/emcn/scroll-area'
import { Section } from '@sim/emcn/section'
import { workspacePath } from '@/lib/navigation/paths'
import styles from '@/app/(product)/_components/chat/panel/panels.module.css'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'

type WorkspacePage = 'workflows' | 'tables' | 'files' | 'logs' | 'settings'

/** A workspace's pages, in the order the panel lists them (docs/platform-brief.md L553). */
const WORKSPACE_PAGES: readonly { page: WorkspacePage; title: string; icon: IconName }[] = [
  { page: 'workflows', title: 'Workflows', icon: 'I118' },
  { page: 'tables', title: 'Tables', icon: 'I033' },
  { page: 'files', title: 'Files', icon: 'I015' },
  { page: 'logs', title: 'Logs', icon: 'I075' },
  { page: 'settings', title: 'Settings', icon: 'I116' },
]

type Level =
  | { kind: 'start' }
  | { kind: 'workspaces' }
  | { kind: 'workspace'; id: string }
  /** A workspace page in the tab at `href`, after the addresses Back returns to. */
  | { kind: 'page'; id: string; href: string; history: readonly string[] }

type PageLevel = Extract<Level, { kind: 'page' }>

const pathOf = (href: string) => href.split('?')[0]

/**
 * The tab after it opens `href`, as a browser's history moves: the same page with a new query
 * replaces itself, the page before it is a step back, and anything else is a step forward.
 */
function openIn(level: PageLevel, href: string): PageLevel {
  const path = pathOf(href)
  const previous = level.history.at(-1)
  if (path === pathOf(level.href)) return { ...level, href }
  if (previous !== undefined && path === pathOf(previous))
    return { ...level, href, history: level.history.slice(0, -1) }
  return { ...level, href, history: [...level.history, level.href] }
}

interface PanelLauncherProps {
  /** The same Recents Home lists, under the bar. */
  recents?: ReactNode
  workspaces: readonly { id: string; name: string }[]
  /** Opens a terminal, on desktop only; without it the launcher starts at the workspace list. */
  onTerminal?: () => void
  /**
   * A workspace page shown in the tab at `href`, beneath Back; `onNavigate` moves the tab to another
   * of the workspace's pages or records. Without it, a page opens at its own address.
   */
  page?: (workspaceId: string, href: string, onNavigate: (href: string) => void) => ReactNode
  /** The tab opened a workspace page, so it holds the reader's place from now on. */
  onPageOpen?: () => void
}

/** Steps up a level; it sits above the rows it leaves, on their text edge (L557). */
function Back({ onBack }: { onBack: () => void }) {
  return (
    <div className={styles.back}>
      <Button iconLeft='I093' onClick={onBack}>
        Back
      </Button>
    </div>
  )
}

/**
 * A new tab (docs/platform-brief.md L547–559), laid out as the sidebar's sections are: Recents on
 * top, under the browser bar on desktop, then the only way to open the panel's modules, as activity
 * rows, all on the tab strip's edge. Desktop offers Terminal and Workspaces; the web goes straight to
 * the workspace list. A workspace lists its pages under a Back, and a chosen page fills the tab
 * beneath Back as it fills its workspace.
 */
export function PanelLauncher({
  recents,
  workspaces,
  onTerminal,
  page,
  onPageOpen,
}: PanelLauncherProps) {
  const hrefFor = usePlatformHref()
  const [level, setLevel] = useState<Level>(onTerminal ? { kind: 'start' } : { kind: 'workspaces' })
  const workspace = 'id' in level ? workspaces.find((item) => item.id === level.id) : undefined
  if (level.kind === 'page' && page) {
    const previous = level.history.at(-1)
    const back = () =>
      setLevel(
        previous === undefined
          ? { kind: 'workspace', id: level.id }
          : { ...level, href: previous, history: level.history.slice(0, -1) }
      )
    const navigate = (href: string) =>
      setLevel((current) => (current.kind === 'page' ? openIn(current, href) : current))
    return (
      <div className={styles.workspacePage}>
        <div className={styles.workspacePageBack}>
          <Back onBack={back} />
        </div>
        {page(level.id, level.href, navigate)}
      </div>
    )
  }
  function destinations(): ReactNode {
    if (level.kind === 'start')
      return (
        <Section label='Open' size='default' empty='Nothing to open'>
          <ActivityRow
            leading={<Icon name='I107' />}
            title='Terminal'
            detail='Run commands in this session'
            onOpen={() => onTerminal?.()}
          />
          <ActivityRow
            leading={<Icon name='I025' />}
            title='Workspaces'
            detail='Open a workspace'
            onOpen={() => setLevel({ kind: 'workspaces' })}
          />
        </Section>
      )
    if (level.kind === 'workspaces') {
      const list = (
        <Section label='Workspaces' size='default' empty='No workspaces'>
          {workspaces.map((item) => (
            <ActivityRow
              key={item.id}
              title={item.name}
              onOpen={() => setLevel({ kind: 'workspace', id: item.id })}
            />
          ))}
        </Section>
      )
      if (!onTerminal) return list
      return (
        <div className={styles.level}>
          <Back onBack={() => setLevel({ kind: 'start' })} />
          {list}
        </div>
      )
    }
    if (level.kind !== 'workspace') return null
    const { id } = level
    return (
      <div className={styles.level}>
        <Back onBack={() => setLevel({ kind: 'workspaces' })} />
        <Section label={workspace?.name ?? 'Workspace'} size='default' empty='No pages'>
          {WORKSPACE_PAGES.map(({ page: section, title, icon }) =>
            page ? (
              <ActivityRow
                key={section}
                leading={<Icon name={icon} />}
                title={title}
                onOpen={() => {
                  setLevel({ kind: 'page', id, href: workspacePath(id, section), history: [] })
                  onPageOpen?.()
                }}
              />
            ) : (
              <ActivityRow
                key={section}
                leading={<Icon name={icon} />}
                title={title}
                href={hrefFor(workspacePath(id, section))}
              />
            )
          )}
        </Section>
      </div>
    )
  }
  return (
    <div className={styles.start}>
      <ScrollArea label='New tab'>
        <div className={styles.startBody}>
          {recents}
          {destinations()}
        </div>
      </ScrollArea>
    </div>
  )
}
