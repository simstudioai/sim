'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Button } from '@sim/emcn/button'
import type { IconName } from '@sim/emcn/icon'
import { Section } from '@sim/emcn/section'
import { RecentItems } from '@sim/emcn-platform/recent-items'
import { generateShortId } from '@sim/utils/id'
import dynamic from 'next/dynamic'
import { OpenPanel } from '@/app/(product)/_components/chat/panel/chat-panel-trigger'
import {
  type LauncherMatch,
  type LauncherWorkspace,
  PanelLauncher,
} from '@/app/(product)/_components/chat/panel/panel-launcher'
import { PanelTabs } from '@/app/(product)/_components/chat/panel/panel-tabs'
import styles from '@/app/(product)/_components/chat/panel/panels.module.css'
import { ResourceContent } from '@/app/(product)/_components/chat/panel/resource-content'
import {
  type ComposerOption,
  referenceKey,
  referenceOptions,
} from '@/app/(product)/_components/composer/reference-options'
import { useDesktopHost } from '@/app/(product)/_components/desktop-host/desktop-host'
import { canOpenPanelBrowser, openPanelBrowser } from '@/app/(product)/_lib/data/browser-open'
import { usePanelSearch } from '@/app/(product)/_lib/data/chat-panel'
import { useViewerId } from '@/app/(product)/_lib/data/chat-restore'
import { useHomeRecents } from '@/app/(product)/_lib/data/home'
import type { PanelPicker, PanelResources } from '@/app/(product)/_lib/data/models/chat-panel'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { canOpenPanelTerminal, openPanelTerminal } from '@/app/(product)/_lib/data/terminal-open'

/** Each resource kind's mark on its tab. */
const RESOURCE_ICONS: Partial<Record<string, IconName>> = {
  file: 'I015',
  table: 'I033',
  workflow: 'I118',
  log: 'I075',
  knowledgebase: 'I082',
  folder: 'I100',
  dashboard: 'I025',
  browser: 'I041',
  terminal: 'I107',
  sources: 'I082',
}

/** Loaded once a launcher opens a workspace page, so a chat that never does never downloads them. */
const WorkspacePageTab = dynamic(
  () =>
    import('@/app/(product)/_components/chat/panel/workspace-resource/page-tab').then(
      (module) => module.WorkspacePageTab
    ),
  { ssr: false }
)

/** Shown while nothing is open, so the panel always has a tab; closing it closes the panel. */
const FIRST_LAUNCHER = 'launcher:first'

interface ResourcePanelsProps {
  panel: PanelResources
  /** Whether the conversation offers its open control before any resource has arrived. */
  alwaysOpenable: boolean
  children: ReactNode
}

/** The workspace page each picker group names with its latest item. */
const LATEST_PAGES = {
  Workflows: 'workflows',
  Tables: 'tables',
  Files: 'files',
  Logs: 'logs',
} as const satisfies Record<string, keyof NonNullable<LauncherWorkspace['latest']>>

const isLatestGroup = (group: string): group is keyof typeof LATEST_PAGES => group in LATEST_PAGES

/**
 * Each workspace with the name of its latest item of each page the picker's reads hold, which list
 * the most recently updated first.
 */
function launcherWorkspaces(options: readonly ComposerOption[]): LauncherWorkspace[] {
  const latest = new Map<string, NonNullable<LauncherWorkspace['latest']>>()
  for (const option of options) {
    if (!option.workspaceId || !isLatestGroup(option.group)) continue
    const names = latest.get(option.workspaceId) ?? {}
    names[LATEST_PAGES[option.group]] ??= option.name
    latest.set(option.workspaceId, names)
  }
  return options.flatMap((option) =>
    option.group === 'Workspaces'
      ? [{ id: option.id, name: option.name, latest: latest.get(option.id) }]
      : []
  )
}

/**
 * A new tab over the picker's workspace reads, which start once a launcher shows, and its own search.
 * A chosen workspace page stays mounted only while its tab is the current one, as a resource's view
 * does; where it is survives in the launcher. On desktop the search also takes an address. What the
 * search opens takes its own tab, and this one gives way to it, as a browser's new tab does.
 */
function LiveLauncher({
  picker,
  visible,
  selected,
  desktopScopeId,
  onPageOpen,
  onReplaced,
}: {
  picker: PanelPicker
  visible: boolean
  selected: boolean
  desktopScopeId: string
  onPageOpen: () => void
  onReplaced: () => void
}) {
  const desktop = useDesktopHost()
  const { onOpen } = picker
  useEffect(() => {
    if (visible) onOpen()
  }, [visible, onOpen])
  const [query, setQuery] = useState('')
  const search = usePanelSearch(query, picker.onPick)
  const matches = search.matches && referenceOptions({ references: search.matches })
  const recents = useHomeRecents(useOrganization(), useViewerId())
  const recentItems = recents.state.status === 'ready' ? recents.state.items : []
  return (
    <PanelLauncher
      recents={
        // As on Home, the line holds its place blank until the read settles, so No recent links
        // never shows before it.
        recents.state.status === 'loading' ? (
          <Section label='Recents' layout='row' size='default' empty='' />
        ) : (
          <RecentItems label='Recents' items={recentItems} onRemove={recents.remove} />
        )
      }
      workspaces={
        picker.settled
          ? launcherWorkspaces(referenceOptions({ references: picker.items }))
          : undefined
      }
      search={{
        query,
        onQueryChange: setQuery,
        matches: matches && groupedMatches(matches),
        onSelect: (key) => {
          const match = matches?.find((option) => referenceKey(option) === key)
          if (match && search.open(match)) onReplaced()
        },
        onVisit:
          desktop && canOpenPanelBrowser()
            ? (input) => {
                openPanelBrowser(desktopScopeId, input)
                onReplaced()
              }
            : undefined,
      }}
      page={(workspaceId, href, onNavigate) =>
        selected && (
          <WorkspacePageTab workspaceId={workspaceId} href={href} onNavigate={onNavigate} />
        )
      }
      onPageOpen={onPageOpen}
      onTerminal={
        desktop && canOpenPanelTerminal() ? () => openPanelTerminal(desktopScopeId) : undefined
      }
    />
  )
}

/** The search's matches under their kinds, in the order the picker lists kinds. */
function groupedMatches(options: readonly ComposerOption[]) {
  const groups = new Map<string, LauncherMatch[]>()
  for (const option of options) {
    const match = {
      key: referenceKey(option),
      name: option.name,
      icon: option.icon,
      detail: option.workspaceName,
    }
    const items = groups.get(option.group)
    if (items) items.push(match)
    else groups.set(option.group, [match])
  }
  return [...groups].map(([group, items]) => ({ group, items }))
}

/**
 * The panel over a chat's real resources. Its resource tabs and selection belong to the chat hook,
 * and a + opens a launcher tab beside them; its width belongs to the divider, which keeps a width
 * per viewer and chat.
 */
export function ResourcePanels({ panel, alwaysOpenable, children }: ResourcePanelsProps) {
  const { resources, collapsed, onSelect, onRemove, onExpand, onCollapse, resize, picker } = panel
  const [expanded, setExpanded] = useState(false)
  const [launchers, setLaunchers] = useState<string[]>([])
  const [shownLauncher, setShownLauncher] = useState<string | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  /** Set by a press inside the panel, so a tab chosen by pointer can be told from the keyboard. */
  const pointer = useRef(false)
  const currentResource = resources.find((resource) => resource.active) ?? resources[0]
  // A resource the chat opens or activates comes to the front, over any launcher.
  const [seenResource, setSeenResource] = useState(currentResource?.id)
  if (seenResource !== currentResource?.id) {
    setSeenResource(currentResource?.id)
    setShownLauncher(null)
  }
  const openLaunchers = launchers.length || resources.length ? launchers : [FIRST_LAUNCHER]
  const current =
    shownLauncher && openLaunchers.includes(shownLauncher)
      ? shownLauncher
      : (currentResource?.id ?? openLaunchers[0] ?? '')
  function hide() {
    onCollapse()
    requestAnimationFrame(() => trigger.current?.focus())
  }
  /** A new tab opens beside the open ones; the first launcher, shown only while nothing else is
   * open, becomes a tab of its own, so the + never replaces it. */
  function addLauncher() {
    const id = `launcher:${generateShortId()}`
    setLaunchers((list) => [...(list.length || resources.length ? list : [FIRST_LAUNCHER]), id])
    setShownLauncher(id)
  }
  /**
   * A launcher showing a workspace page stays open beside the chat's resources; the first one,
   * which otherwise gives way to the first resource that arrives, becomes a tab of its own.
   */
  function keepLauncher(id: string) {
    setLaunchers((list) => (list.includes(id) ? list : [...list, id]))
  }
  function dropLauncher(id: string) {
    setLaunchers((list) => list.filter((item) => item !== id))
    if (shownLauncher === id) setShownLauncher(null)
  }
  /** Closing the only tab closes the panel, as closing a browser's last tab does. */
  function closeLauncher(id: string) {
    if (!resources.length && openLaunchers.length === 1) hide()
    else dropLauncher(id)
  }
  const tabs = [
    ...resources.map((resource) => ({
      id: resource.id,
      label: resource.title,
      icon: RESOURCE_ICONS[resource.type],
      content: (
        <ResourceContent
          resource={resource}
          visible={!collapsed && resource.id === current}
          selected={resource.id === current}
          desktopScopeId={panel.desktopScopeId}
        />
      ),
    })),
    ...openLaunchers.map((id) => ({
      id,
      label: 'New tab',
      content: (
        <LiveLauncher
          picker={picker}
          desktopScopeId={panel.desktopScopeId}
          visible={!collapsed && id === current}
          selected={id === current}
          onPageOpen={() => keepLauncher(id)}
          onReplaced={() => dropLauncher(id)}
        />
      ),
    })),
  ]
  return (
    <OpenPanel.Provider
      value={
        alwaysOpenable || resources.length
          ? (element) => {
              trigger.current = element
              onExpand()
            }
          : null
      }
    >
      <div
        className={styles.frame}
        data-panel-open={!collapsed}
        data-expanded={!collapsed && expanded}
      >
        <div className={styles.conversation}>{children}</div>
        <div
          className={styles.divider}
          role='separator'
          tabIndex={0}
          aria-orientation='vertical'
          aria-label='Resize resource view'
          hidden={collapsed || expanded}
          onPointerDown={resize.onPointerDown}
          onKeyDown={resize.onKeyDown}
          onFocus={resize.onFocus}
        />
        <aside
          ref={resize.panelRef}
          className={styles.panel}
          aria-label='Chat panel'
          hidden={collapsed}
          data-mothership-panel=''
          onPointerDownCapture={() => {
            pointer.current = true
            panel.onInteraction()
          }}
          onKeyDownCapture={() => {
            pointer.current = false
            panel.onInteraction()
          }}
        >
          <PanelTabs
            tabs={tabs}
            current={current}
            expanded={expanded}
            onSelect={(id) => {
              if (openLaunchers.includes(id)) {
                setShownLauncher(id)
                return
              }
              setShownLauncher(null)
              onSelect(id, pointer.current)
            }}
            onRemove={(id) => {
              if (openLaunchers.includes(id)) closeLauncher(id)
              else onRemove(id)
            }}
            onAdd={addLauncher}
            actions={
              current === currentResource?.id &&
              currentResource.href &&
              currentResource.workspaceId && (
                <Button
                  iconLeft='I030'
                  label='Open'
                  aria-label={`Open ${currentResource.title}`}
                  href={currentResource.href}
                />
              )
            }
            onExpand={() => setExpanded((value) => !value)}
            onHide={hide}
          />
        </aside>
      </div>
    </OpenPanel.Provider>
  )
}
