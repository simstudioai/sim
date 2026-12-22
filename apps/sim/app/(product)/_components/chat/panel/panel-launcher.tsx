'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { Icon, type IconName } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { ScrollArea } from '@sim/emcn/scroll-area'
import { SearchField } from '@sim/emcn/search-field'
import { Section } from '@sim/emcn/section'
import { workspacePath } from '@/lib/navigation/paths'
import styles from '@/app/(product)/_components/chat/panel/panels.module.css'
import { isSearchQueryInput } from '@/app/(product)/_lib/data/browser-page-issue'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'

/** A workspace page the launcher opens: its four kinds, and its settings. */
type WorkspacePage = 'workflows' | 'tables' | 'files' | 'logs' | 'settings'
type KindPage = Exclude<WorkspacePage, 'settings'>

/** The pages a workspace's grid offers, in its tabs' order (docs/platform-brief.md L553). */
const KINDS: readonly { page: KindPage; title: string; icon: IconName }[] = [
  { page: 'workflows', title: 'Workflows', icon: 'I118' },
  { page: 'tables', title: 'Tables', icon: 'I033' },
  { page: 'files', title: 'Files', icon: 'I015' },
  { page: 'logs', title: 'Logs', icon: 'I075' },
]

export interface LauncherWorkspace {
  id: string
  name: string
  /** The name of its most recently updated item of each kind the panel has read. */
  latest?: Partial<Record<KindPage, string>>
}

/** One of the search's matches, by the key its pick is chosen with. */
export interface LauncherMatch {
  key: string
  name: string
  icon: IconName
  /** Where it lives, such as its workspace. */
  detail?: string
}

interface LauncherSearch {
  query: string
  /** The matches for `query`, by kind; nothing while they are not yet for it. */
  matches?: readonly { group: string; items: readonly LauncherMatch[] }[]
  onQueryChange: (query: string) => void
  /** Opens a match in its own tab, in this one's place. */
  onSelect: (key: string) => void
  /** Opens what is typed in the browser, an address or a web search, on desktop only. */
  onVisit?: (input: string) => void
}

type Level =
  | { kind: 'start' }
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
  /** The same Recents Home lists, under the workspace's kinds. */
  recents?: ReactNode
  /** Absent while their read is pending, when the tab paints no workspace. */
  workspaces?: readonly LauncherWorkspace[]
  /** A search across every workspace's items. */
  search: LauncherSearch
  /** Opens a terminal, on desktop only, from a row under the workspace's pages. */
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
 * A new tab (docs/platform-brief.md L541–559), a start page as Codex's is: one search across every
 * workspace's items first, which on desktop also takes an address; then a workspace, picked on the
 * left of its own line, its pages as activity rows two abreast, each under its latest item; the
 * terminal on desktop; and Recents. Typing turns the page into the search's matches, each opening
 * in its own tab. A page fills the tab beneath Back as it fills its workspace.
 */
export function PanelLauncher({
  recents,
  workspaces,
  search,
  onTerminal,
  page,
  onPageOpen,
}: PanelLauncherProps) {
  const hrefFor = usePlatformHref()
  const [level, setLevel] = useState<Level>({ kind: 'start' })
  const [chosen, setChosen] = useState<string>()
  if (level.kind === 'page' && page) {
    const previous = level.history.at(-1)
    const back = () =>
      setLevel(
        previous === undefined
          ? { kind: 'start' }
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
  const workspace = workspaces?.find((item) => item.id === chosen) ?? workspaces?.[0]
  const typed = search.query.trim()
  function pick(key: string) {
    search.onQueryChange('')
    search.onSelect(key)
  }
  /**
   * Enter opens what was typed when it is an address, then the first match; on desktop, anything
   * else is searched in the browser.
   */
  function submit() {
    const first = search.matches?.[0]?.items[0]
    const address = Boolean(typed) && !isSearchQueryInput(typed)
    if (first && !(search.onVisit && address)) pick(first.key)
    else if (search.onVisit && typed) {
      search.onQueryChange('')
      search.onVisit(typed)
    }
  }
  function open(workspaceId: string, section: WorkspacePage) {
    setLevel({
      kind: 'page',
      id: workspaceId,
      href: workspacePath(workspaceId, section),
      history: [],
    })
    onPageOpen?.()
  }
  function results(): ReactNode {
    const matches = search.matches
    if (!matches) return null
    if (!matches.length)
      return <Section label='Results' size='default' empty='No matching resources' />
    return matches.map(({ group, items }) => (
      <Section key={group} label={group} size='default' empty=''>
        {items.map((item) => (
          <ActivityRow
            key={item.key}
            leading={<Icon name={item.icon} />}
            title={item.name}
            detail={item.detail}
            onOpen={() => pick(item.key)}
          />
        ))}
      </Section>
    ))
  }
  function kinds(): ReactNode {
    if (!workspaces) return null
    if (!workspace) return <Section label='Workspaces' size='default' empty='No workspaces yet' />
    const { id, name, latest } = workspace
    return (
      <section className={styles.workspace} aria-label='Workspaces'>
        <div className={styles.scope}>
          <Menu
            label='Workspace'
            icon='I025'
            triggerSize='default'
            options={workspaces.map((item) => ({ label: item.name, value: item.id }))}
            value={id}
            onValueChange={setChosen}
          />
          {page ? (
            <Button
              label='Workspace settings'
              iconLeft='I116'
              onClick={() => open(id, 'settings')}
            />
          ) : (
            <Button
              label='Workspace settings'
              iconLeft='I116'
              href={hrefFor(workspacePath(id, 'settings'))}
            />
          )}
        </div>
        <ul className={styles.kinds} aria-label={`${name} pages`}>
          {KINDS.map(({ page: section, title, icon }) =>
            page ? (
              <ActivityRow
                key={section}
                leading={<Icon name={icon} />}
                title={title}
                detail={latest?.[section]}
                density='comfortable'
                onOpen={() => open(id, section)}
              />
            ) : (
              <ActivityRow
                key={section}
                leading={<Icon name={icon} />}
                title={title}
                detail={latest?.[section]}
                density='comfortable'
                href={hrefFor(workspacePath(id, section))}
              />
            )
          )}
        </ul>
      </section>
    )
  }
  const searching = Boolean(typed)
  return (
    <div className={styles.start}>
      <ScrollArea label='New tab'>
        <div className={styles.startBody}>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              submit()
            }}
          >
            <SearchField
              label={search.onVisit ? 'Search or enter a URL' : 'Search resources'}
              placeholder={search.onVisit ? 'Search or enter a URL…' : 'Search resources…'}
              value={search.query}
              onValueChange={search.onQueryChange}
            />
          </form>
          <div className={styles.sections}>
            {searching ? (
              results()
            ) : (
              <>
                {kinds()}
                {onTerminal && (
                  <ul className={styles.tools} aria-label='Session'>
                    <ActivityRow
                      leading={<Icon name='I107' />}
                      title='Terminal'
                      density='comfortable'
                      onOpen={onTerminal}
                    />
                  </ul>
                )}
                {recents}
              </>
            )}
          </div>
        </div>
      </ScrollArea>
    </div>
  )
}
