'use client'

import { useId, useState } from 'react'
import { Button, CheckboxRow, cn, DisclosureChevron, OverflowText } from '@sim/emcn'

export interface ForkFileTreeItem {
  id: string
  label: string
}

export interface ForkFileTreeFolder {
  id: string
  name: string
  files: ForkFileTreeItem[]
}

/** A flat copyable file with its folder grouping, before {@link groupForkFilesIntoFolders}. */
export interface ForkFlatFile {
  id: string
  label: string
  folderId: string | null
  folderName: string | null
}

/**
 * Group flat files into folders (sorted by name, each file sorted by label) plus a root bucket
 * for files with no folder. A file whose folder id is set but whose name is null (its folder was
 * deleted) falls into the root bucket, so it stays selectable rather than hiding under a phantom.
 */
export function groupForkFilesIntoFolders(files: ForkFlatFile[]): {
  folders: ForkFileTreeFolder[]
  rootFiles: ForkFileTreeItem[]
} {
  const folderById = new Map<string, ForkFileTreeFolder>()
  const rootFiles: ForkFileTreeItem[] = []
  for (const file of files) {
    const item: ForkFileTreeItem = { id: file.id, label: file.label }
    if (file.folderId && file.folderName) {
      let folder = folderById.get(file.folderId)
      if (!folder) {
        folder = { id: file.folderId, name: file.folderName, files: [] }
        folderById.set(file.folderId, folder)
      }
      folder.files.push(item)
    } else {
      rootFiles.push(item)
    }
  }
  const folders = Array.from(folderById.values()).sort((a, b) => a.name.localeCompare(b.name))
  for (const folder of folders) folder.files.sort((a, b) => a.label.localeCompare(b.label))
  rootFiles.sort((a, b) => a.label.localeCompare(b.label))
  return { folders, rootFiles }
}

interface ForkFileTreeProps {
  folders: ForkFileTreeFolder[]
  rootFiles: ForkFileTreeItem[]
  isSelected: (fileId: string) => boolean
  onToggleFile: (fileId: string, checked: boolean) => void
  /** Toggle every file in a folder at once (the folder-level select-all). */
  onToggleMany: (fileIds: string[], checked: boolean) => void
  disabled?: boolean
}

/**
 * Folder ▸ file collapsible tree shared by the fork picker and the sync copy selector, so both
 * surfaces group files identically. Each folder is a {@link ForkTreeGroupRow} whose chevron
 * expands it to its files; files with no folder render at the top level. Files are the only copyable kind that
 * nests - tables, knowledge bases, custom tools, and skills stay flat at the top level.
 */
export function ForkFileTree({
  folders,
  rootFiles,
  isSelected,
  onToggleFile,
  onToggleMany,
  disabled = false,
}: ForkFileTreeProps) {
  return (
    <div className='flex flex-col gap-0.5'>
      {folders.map((folder) => (
        <ForkFileFolderRow
          key={folder.id}
          folder={folder}
          isSelected={isSelected}
          onToggleFile={onToggleFile}
          onToggleMany={onToggleMany}
          disabled={disabled}
        />
      ))}
      {rootFiles.map((file) => (
        <ForkTreeItemRow
          key={file.id}
          label={file.label}
          checked={isSelected(file.id)}
          onToggle={(checked) => onToggleFile(file.id, checked)}
          disabled={disabled}
        />
      ))}
    </div>
  )
}

interface ForkFileFolderRowProps {
  folder: ForkFileTreeFolder
  isSelected: (fileId: string) => boolean
  onToggleFile: (fileId: string, checked: boolean) => void
  onToggleMany: (fileIds: string[], checked: boolean) => void
  disabled: boolean
}

function ForkFileFolderRow({
  folder,
  isSelected,
  onToggleFile,
  onToggleMany,
  disabled,
}: ForkFileFolderRowProps) {
  const [expanded, setExpanded] = useState(false)
  const fileIds = folder.files.map((file) => file.id)

  return (
    <div className='flex flex-col gap-0.5'>
      <ForkTreeGroupRow
        label={folder.name}
        total={fileIds.length}
        selectedCount={fileIds.filter(isSelected).length}
        onToggle={(checked) => onToggleMany(fileIds, checked)}
        expanded={expanded}
        onExpandedChange={setExpanded}
        disabled={disabled}
      />
      {expanded &&
        folder.files.map((file) => (
          <ForkTreeItemRow
            key={file.id}
            label={file.label}
            checked={isSelected(file.id)}
            onToggle={(checked) => onToggleFile(file.id, checked)}
            disabled={disabled}
            nested
          />
        ))}
    </div>
  )
}

interface ForkTreeGroupRowProps {
  label: string
  total: number
  selectedCount: number
  /** Chooses or clears the whole group. */
  onToggle: (checked: boolean) => void
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  disabled: boolean
  /** Sets the box on the edge of the field title above: a top-level kind, not a folder in a tray. */
  bleed?: boolean
}

/**
 * A group in the fork copy pickers (a resource kind, a file folder), one control tall: its
 * checkbox and label choose the whole group (mixed while only part is chosen), then the chosen
 * count, then the chevron, which alone expands it.
 */
export function ForkTreeGroupRow({
  label,
  total,
  selectedCount,
  onToggle,
  expanded,
  onExpandedChange,
  disabled,
  bleed,
}: ForkTreeGroupRowProps) {
  const id = useId()
  const state = selectedCount === 0 ? false : selectedCount === total ? true : 'indeterminate'
  return (
    <CheckboxRow
      id={id}
      size='sm'
      checked={state}
      onCheckedChange={() => onToggle(state !== true)}
      disabled={disabled}
      bleed={bleed}
      trailing={
        <>
          <span className='shrink-0 text-caption text-[var(--text-muted)] tabular-nums'>
            {selectedCount > 0 ? `${selectedCount}/${total}` : total}
          </span>
          <Button
            variant='quiet'
            size='icon-sm'
            aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`}
            aria-expanded={expanded}
            onClick={() => onExpandedChange(!expanded)}
          >
            <DisclosureChevron expanded={expanded} />
          </Button>
        </>
      }
    >
      <OverflowText label={label} className='flex-1 text-sm text-[var(--text-primary)]' />
    </CheckboxRow>
  )
}

interface ForkTreeItemRowProps {
  label: string
  checked: boolean
  onToggle: (checked: boolean) => void
  disabled: boolean
  /** Under a group: indented one checkbox in, so it sits under the group's label. */
  nested?: boolean
}

/** One choosable item in the fork copy pickers, one control tall; its label toggles it. */
export function ForkTreeItemRow({
  label,
  checked,
  onToggle,
  disabled,
  nested,
}: ForkTreeItemRowProps) {
  const id = useId()
  return (
    <CheckboxRow
      id={id}
      size='sm'
      checked={checked}
      onCheckedChange={(value) => onToggle(value === true)}
      disabled={disabled}
      className={cn(nested && 'ml-5.5')}
    >
      <OverflowText label={label} className='flex-1 text-sm text-[var(--text-primary)]' />
    </CheckboxRow>
  )
}
