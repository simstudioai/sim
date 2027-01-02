'use client'

import { useMemo, useState } from 'react'
import {
  ForkFileTree,
  type ForkFlatFile,
  ForkTreeGroupRow,
  ForkTreeItemRow,
  groupForkFilesIntoFolders,
} from '@/ee/workspace-forking/components/fork-file-tree/fork-file-tree'

/** A flat copyable resource (table / KB / custom tool / skill / MCP server) in the picker. */
interface ForkResourcePickerItem {
  id: string
  label: string
}

interface ResourceKindRowProps {
  label: string
  items: ForkResourcePickerItem[]
  selected: Set<string>
  /** Toggle the given ids on/off. Used by the select-all header checkbox. */
  onToggleMany: (ids: string[], checked: boolean) => void
  onToggleItem: (id: string, checked: boolean) => void
  disabled?: boolean
}

/**
 * One expandable resource kind in the fork / sync copy picker: a {@link ForkTreeGroupRow} that
 * chooses the whole kind plus, when its chevron expands it, a scrollable list of resources so
 * the user can copy a specific subset. Shared by the fork modal's "Copy resources" and the sync
 * modal's "Copy resources" so the two surfaces stay identical. Files nest in a folder tree
 * instead - use {@link FileKindRow}.
 *
 * Expanded body uses the settings MCP expand pattern (`border-t` + `--surface-2`) so items
 * read as contained in the kind rather than indented siblings of other kinds.
 */
export function ResourceKindRow({
  label,
  items,
  selected,
  onToggleMany,
  onToggleItem,
  disabled = false,
}: ResourceKindRowProps) {
  const [expanded, setExpanded] = useState(false)
  const ids = items.map((item) => item.id)

  return (
    <div className='flex flex-col'>
      <ForkTreeGroupRow
        label={label}
        total={items.length}
        selectedCount={ids.filter((id) => selected.has(id)).length}
        onToggle={(checked) => onToggleMany(ids, checked)}
        expanded={expanded}
        onExpandedChange={setExpanded}
        disabled={disabled}
        bleed
      />
      {expanded ? (
        <div className='mt-1 flex max-h-44 flex-col gap-0.5 overflow-y-auto border-t border-[var(--border)] bg-[var(--surface-2)] p-1'>
          {items.map((item) => (
            <ForkTreeItemRow
              key={item.id}
              label={item.label}
              checked={selected.has(item.id)}
              onToggle={(checked) => onToggleItem(item.id, checked)}
              disabled={disabled}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

interface FileKindRowProps {
  label: string
  files: ForkFlatFile[]
  selected: Set<string>
  onToggleAll: (selectAll: boolean) => void
  onToggleItem: (id: string, checked: boolean) => void
  onToggleMany: (ids: string[], checked: boolean) => void
  disabled?: boolean
}

/**
 * The Files kind: a {@link ForkTreeGroupRow} whose chevron expands it to a folder ▸ file tree, so
 * the user can copy a whole folder or a specific file. Files are the only copyable kind that
 * nests; every other kind uses the flat {@link ResourceKindRow}. Shared by the fork and sync copy
 * pickers so both group files identically.
 */
export function FileKindRow({
  label,
  files,
  selected,
  onToggleAll,
  onToggleItem,
  onToggleMany,
  disabled = false,
}: FileKindRowProps) {
  const [expanded, setExpanded] = useState(false)

  const { folders, rootFiles } = useMemo(() => groupForkFilesIntoFolders(files), [files])

  return (
    <div className='flex flex-col'>
      <ForkTreeGroupRow
        label={label}
        total={files.length}
        selectedCount={files.filter((file) => selected.has(file.id)).length}
        onToggle={onToggleAll}
        expanded={expanded}
        onExpandedChange={setExpanded}
        disabled={disabled}
        bleed
      />

      {expanded ? (
        <div className='mt-1 border-t border-[var(--border)] bg-[var(--surface-2)] p-1'>
          <ForkFileTree
            folders={folders}
            rootFiles={rootFiles}
            isSelected={(id) => selected.has(id)}
            onToggleFile={onToggleItem}
            onToggleMany={onToggleMany}
            disabled={disabled}
          />
        </div>
      ) : null}
    </div>
  )
}
