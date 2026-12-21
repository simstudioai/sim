'use client'

import { useState } from 'react'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import {
  type ComposerOption,
  referenceKey,
} from '@/app/(product)/_components/composer/reference-options'
import type { ComposerController } from '@/app/(product)/_lib/data/models/composer'
import { WORKSPACE_TABS, type WorkspaceTab } from '@/app/(product)/_lib/workspace-navigation'

interface ResourceMenuProps {
  /** The trigger's accessible name and tooltip. */
  label: string
  items: readonly ComposerOption[]
  /** Workspaces whose resources are not in `items` yet, which their rows ask for as they open. */
  pending?: ComposerController['browsePending']
  onOpenWorkspace?: (workspaceId: string) => void
  onSelect: (item: ComposerOption) => void
  onOpenChange: (open: boolean) => void
  /** The menu's search as typed, which the host answers. */
  onSearchChange?: (query: string) => void
  /** Upload rows head the menu when given, as the composer's attachment menu has. */
  onUploadFiles?: () => void
  onUploadFolder?: () => void
}

type SelectResource = ResourceMenuProps['onSelect']

/** The reference group each workspace page lists; Teammates and Settings hold nothing to attach. */
const TAB_GROUPS: Partial<Record<WorkspaceTab, string>> = {
  workflows: 'Workflows',
  tables: 'Tables',
  files: 'Files',
  knowledge: 'Knowledge bases',
  logs: 'Logs',
}

function groupItems<Key>(
  items: readonly ComposerOption[],
  getKey: (item: ComposerOption) => Key
): Map<Key, ComposerOption[]> {
  const groups = new Map<Key, ComposerOption[]>()
  for (const item of items) {
    const key = getKey(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

function selection(item: ComposerOption, select: SelectResource): MenuAction {
  return {
    id: referenceKey(item),
    label: item.name,
    icon: item.icon,
    onSelect: () => select(item),
  }
}

/** A workspace's resources under its tabs' names, top to bottom as the tabs run left to right. */
function resourceRows(items: readonly ComposerOption[], select: SelectResource): MenuAction[] {
  return WORKSPACE_TABS.flatMap(({ section, label }) =>
    items
      .filter((item) => item.group === TAB_GROUPS[section])
      .map((item, index) => ({
        ...selection(item, select),
        headingBefore: index === 0 ? label : undefined,
      }))
  )
}

function browseRows(
  items: readonly ComposerOption[],
  select: SelectResource,
  pending: ResourceMenuProps['pending'],
  openWorkspace: ResourceMenuProps['onOpenWorkspace']
): MenuAction[] {
  const resources = groupItems(
    items.filter((item) => item.group !== 'Workspaces'),
    (item) => item.workspaceId
  )
  return items
    .filter((item) => item.group === 'Workspaces')
    .map((workspace): MenuAction => {
      // A workspace is named by its text alone (docs/platform-brief.md L295).
      const row = { id: workspace.id, label: workspace.name }
      const status = pending?.[workspace.id]
      if (status === 'loading')
        return { ...row, loading: true, children: [], onOpen: () => openWorkspace?.(workspace.id) }
      if (status === 'failed')
        return {
          ...row,
          children: [
            {
              id: 'retry',
              label: 'Try again',
              headingBefore: 'Resources could not load',
              onSelect: () => openWorkspace?.(workspace.id),
            },
          ],
        }
      const [first, ...rest] = resourceRows(resources.get(workspace.id) ?? [], select)
      return {
        ...row,
        children: first
          ? [first, ...rest]
          : [{ id: 'none', label: 'No resources yet', disabled: true }],
      }
    })
}

function searchRows(
  items: readonly ComposerOption[],
  query: string,
  select: SelectResource
): MenuAction[] {
  const matches = items.filter((item) =>
    [item.name, item.workspaceName, item.group, item.folderFor].some((label) =>
      label?.toLowerCase().includes(query)
    )
  )
  return matches.map((item, index) => ({
    ...selection(item, select),
    headingBefore: matches[index - 1]?.group !== item.group ? item.group : undefined,
  }))
}

export function ResourceMenu({
  label,
  items,
  pending,
  onOpenWorkspace,
  onSelect,
  onOpenChange,
  onSearchChange,
  onUploadFiles,
  onUploadFolder,
}: ResourceMenuProps) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  let actions: MenuAction[] = []
  if (open) {
    actions = query
      ? searchRows(items, query, onSelect)
      : [
          ...(onUploadFiles
            ? [
                {
                  id: 'upload',
                  label: 'Upload files',
                  icon: 'I117' as const,
                  onSelect: onUploadFiles,
                },
              ]
            : []),
          ...(onUploadFolder
            ? [
                {
                  id: 'upload-folder',
                  label: 'Upload folder',
                  icon: 'I100' as const,
                  onSelect: onUploadFolder,
                },
              ]
            : []),
          ...browseRows(items, onSelect, pending, onOpenWorkspace).map((action, index) => ({
            ...action,
            separatorBefore: index === 0 && Boolean(onUploadFiles || onUploadFolder),
          })),
        ]
  }
  return (
    <Menu
      label={label}
      icon='I074'
      triggerSize='default'
      triggerShape='round'
      actions={actions}
      search={{
        label: 'Search resources',
        value: search,
        onValueChange: (value) => {
          setSearch(value)
          onSearchChange?.(value)
        },
      }}
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        onOpenChange(next)
      }}
    />
  )
}
