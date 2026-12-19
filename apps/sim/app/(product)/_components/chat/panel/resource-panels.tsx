'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Button } from '@sim/emcn/button'
import type { IconName } from '@sim/emcn/icon'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { Section } from '@sim/emcn/section'
import { RecentItems } from '@sim/emcn-platform/recent-items'
import { generateShortId } from '@sim/utils/id'
import dynamic from 'next/dynamic'
import { AddressBar } from '@/app/(product)/_components/chat/panel/address-bar'
import { OpenPanel } from '@/app/(product)/_components/chat/panel/chat-panel-trigger'
import { PanelLauncher } from '@/app/(product)/_components/chat/panel/panel-launcher'
import { PanelTabs } from '@/app/(product)/_components/chat/panel/panel-tabs'
import styles from '@/app/(product)/_components/chat/panel/panels.module.css'
import { ResourceContent } from '@/app/(product)/_components/chat/panel/resource-content'
import {
  type ComposerOption,
  referenceOptions,
} from '@/app/(product)/_components/composer/reference-options'
import { useDesktopHost } from '@/app/(product)/_components/desktop-host/desktop-host'
import { canOpenPanelBrowser, openPanelBrowser } from '@/app/(product)/_lib/data/browser-open'
import { useViewerId } from '@/app/(product)/_lib/data/chat-restore'
import { useHomeRecents } from '@/app/(product)/_lib/data/home'
import type { PanelResources } from '@/app/(product)/_lib/data/models/chat-panel'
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

/**
 * A new tab over the picker's workspace reads, which start once a launcher shows. A chosen workspace
 * page stays mounted only while its tab is the current one, as a resource's view does; where it is
 * survives in the launcher.
 */
/** The browser menu's page rows (as `BrowserSession` lists them), unavailable until a page opens. */
const NEW_PAGE_MENU = [
  { id: 'find', label: 'Find in page', disabled: true },
  { id: 'zoom-in', label: 'Zoom in', separatorBefore: true, disabled: true },
  { id: 'zoom-out', label: 'Zoom out', disabled: true },
  { id: 'zoom-reset', label: 'Actual size', disabled: true },
] as const satisfies readonly MenuAction[]

function LiveLauncher({
  options,
  visible,
  selected,
  desktopScopeId,
  onOpen,
  onPageOpen,
}: {
  options: readonly ComposerOption[]
  visible: boolean
  selected: boolean
  desktopScopeId: string
  onOpen: () => void
  onPageOpen: () => void
}) {
  const desktop = useDesktopHost()
  useEffect(() => {
    if (visible) onOpen()
  }, [visible, onOpen])
  const workspaces = options.filter((option) => option.group === 'Workspaces')
  const recents = useHomeRecents(useOrganization(), useViewerId())
  const recentItems = recents.state.status === 'ready' ? recents.state.items : []
  const launcher = (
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
      workspaces={workspaces.map((option) => ({ id: option.id, name: option.name }))}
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
  if (!desktop || !canOpenPanelBrowser()) return launcher
  // On desktop a new tab is the browser's new page (L533–545): its bar on top, with no page yet to
  // step through, and what it opens becomes a browser tab beside it.
  return (
    <>
      <div className={styles.browserTools}>
        <Button label='Previous browser page' iconLeft='I093' disabled />
        <div className={styles.forward}>
          <Button label='Next browser page' iconLeft='I093' disabled />
        </div>
        <Button label='Reload page' iconLeft='I065' disabled />
        <AddressBar
          address=''
          links={recentItems.flatMap((item) => (item.href ? [item.href] : []))}
          onVisit={(address) => openPanelBrowser(desktopScopeId, address)}
        />
        <Menu label='Browser actions' icon='I108' align='end' actions={NEW_PAGE_MENU} />
      </div>
      {launcher}
    </>
  )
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
  const options = referenceOptions({ references: picker.items })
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
      icon: 'I074' as const,
      content: (
        <LiveLauncher
          options={options}
          desktopScopeId={panel.desktopScopeId}
          visible={!collapsed && id === current}
          selected={id === current}
          onOpen={picker.onOpen}
          onPageOpen={() => keepLauncher(id)}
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
