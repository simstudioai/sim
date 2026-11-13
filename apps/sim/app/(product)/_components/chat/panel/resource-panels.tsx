'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Button } from '@sim/emcn/button'
import type { IconName } from '@sim/emcn/icon'
import { RecentItems } from '@sim/emcn-platform/recent-items'
import { generateShortId } from '@sim/utils/id'
import { OpenPanel } from '@/app/(product)/_components/chat/panel/chat-panel-trigger'
import {
  type LauncherItem,
  PanelLauncher,
  type WorkspacePage,
} from '@/app/(product)/_components/chat/panel/panel-launcher'
import { PanelTabs } from '@/app/(product)/_components/chat/panel/panel-tabs'
import styles from '@/app/(product)/_components/chat/panel/panels.module.css'
import { ResourceContent } from '@/app/(product)/_components/chat/panel/resource-content'
import {
  type ComposerOption,
  referenceOptions,
} from '@/app/(product)/_components/composer/reference-options'
import { useViewerId } from '@/app/(product)/_lib/data/chat-restore'
import { useHomeRecents } from '@/app/(product)/_lib/data/home'
import type { PanelResources } from '@/app/(product)/_lib/data/models/chat-panel'
import { useOrganization } from '@/app/(product)/_lib/data/organization'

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

/** The picker family a workspace page lists. */
const PAGE_GROUPS: Partial<Record<WorkspacePage, string>> = {
  workflows: 'Workflows',
  tables: 'Tables',
  files: 'Files',
  logs: 'Logs',
}

/** Shown while nothing is open, so the panel always has a tab; closing it closes the panel. */
const FIRST_LAUNCHER = 'launcher:first'

interface ResourcePanelsProps {
  panel: PanelResources
  /** Whether the conversation offers its open control before any resource has arrived. */
  alwaysOpenable: boolean
  children: ReactNode
}

/** A new tab over the picker's reads, which start once a launcher shows. */
function LiveLauncher({
  options,
  visible,
  onOpen,
  onItem,
}: {
  options: readonly ComposerOption[]
  visible: boolean
  onOpen: () => void
  onItem: (option: ComposerOption) => void
}) {
  useEffect(() => {
    if (visible) onOpen()
  }, [visible, onOpen])
  const workspaces = options.filter((option) => option.group === 'Workspaces')
  const byId = new Map(options.map((option) => [`${option.group}:${option.id}`, option]))
  function pageItems(workspaceId: string, page: WorkspacePage): LauncherItem[] | null {
    const group = PAGE_GROUPS[page]
    const rows = options.filter(
      (option) => option.group === group && option.workspaceId === workspaceId
    )
    if (!rows.length) return null
    return rows.map((option) => ({
      id: `${option.group}:${option.id}`,
      name: option.name,
      icon: option.icon,
      providerId: option.providerId,
    }))
  }
  const recents = useHomeRecents(useOrganization(), useViewerId())
  return (
    <PanelLauncher
      recents={
        <RecentItems
          label='Recents'
          items={recents.state.status === 'ready' ? recents.state.items : []}
          onRemove={recents.remove}
        />
      }
      workspaces={workspaces.map((option) => ({ id: option.id, name: option.name }))}
      pageItems={pageItems}
      onItem={(item) => {
        const option = byId.get(item.id)
        if (option) onItem(option)
      }}
    />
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
  function addLauncher() {
    const id = `launcher:${generateShortId()}`
    setLaunchers((list) => [...list, id])
    setShownLauncher(id)
  }
  /** A launcher goes once it opens something; the first one goes by itself as that opens. */
  function dropLauncher(id: string) {
    setLaunchers((list) => list.filter((item) => item !== id))
    if (shownLauncher === id) setShownLauncher(null)
  }
  /** Closing the only tab closes the panel, as closing a browser's last tab does. */
  function closeLauncher(id: string) {
    if (id === FIRST_LAUNCHER) hide()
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
          options={options}
          visible={!collapsed && id === current}
          onOpen={picker.onOpen}
          onItem={(option) => {
            picker.onSelect(option)
            dropLauncher(id)
          }}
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
                  label={`Open ${currentResource.title}`}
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
