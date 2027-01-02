'use client'

import { Fragment } from 'react'
import {
  Chip,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import type { Editor } from '@tiptap/core'
import {
  filterSlashCommands,
  insertBlock,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/slash-command/commands'
import { useFileControlsEdge } from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-controls'

interface InsertMenuProps {
  editor: Editor
  /** While the document can't be written, such as before a shared one has synced. */
  disabled: boolean
}

/**
 * Every block the `/` menu offers, in the file's control bar, so a writer need not know the key.
 * It leads the host's bar when the slot does.
 */
export function InsertMenu({ editor, disabled }: InsertMenuProps) {
  const edge = useFileControlsEdge()
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Chip leftIcon={Plus} mobileIconOnly edge={edge} disabledReason='File is read-only for now'>
          Insert
        </Chip>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align='start'
        width='menu'
        onCloseAutoFocus={(event) => {
          if (editor.isFocused) event.preventDefault()
        }}
      >
        <InsertMenuItems editor={editor} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface InsertMenuItemsProps {
  editor: Editor
}

/** Mounts as the menu opens, so it reads the editor's image upload and chart support as they are then. */
function InsertMenuItems({ editor }: InsertMenuItemsProps) {
  const commands = filterSlashCommands('', {
    allowImages: editor.storage.slashCommand.insertImage != null,
    allowCharts: !editor.storage.slashCommand.withoutCharts,
  })
  return commands.map((command, index) => (
    <Fragment key={command.title}>
      {command.group !== commands[index - 1]?.group && (
        <DropdownMenuLabel>{command.group}</DropdownMenuLabel>
      )}
      <DropdownMenuItem
        onSelect={() => {
          if (!editor.isDestroyed && editor.isEditable) insertBlock(editor, command)
        }}
      >
        <command.icon />
        {command.title}
        {command.shortcut && <DropdownMenuShortcut>{command.shortcut}</DropdownMenuShortcut>}
      </DropdownMenuItem>
    </Fragment>
  ))
}
