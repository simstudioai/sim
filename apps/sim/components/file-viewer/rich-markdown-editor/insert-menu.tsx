'use client'

import { Menu } from '@sim/emcn/menu'
import type { Editor } from '@tiptap/core'
import {
  filterSlashCommands,
  insertBlock,
} from '@/components/file-viewer/rich-markdown-editor/slash-commands'

interface InsertMenuProps {
  editor: Editor
  /** While the document cannot be written to, such as before a shared one has synced. */
  disabled: boolean
}

/** Every block the `/` menu offers, for the file's control bar, so a writer need not know the key. */
export function InsertMenu({ editor, disabled }: InsertMenuProps) {
  return (
    <Menu
      label='Insert'
      icon='I074'
      triggerText='Insert'
      triggerSize='default'
      disabled={disabled}
      actions={() =>
        filterSlashCommands('', {
          allowImages: editor.storage.slashCommand.insertImage != null,
        }).map((command, index, commands) => ({
          id: command.title,
          label: command.title,
          icon: command.icon,
          headingBefore: command.group === commands[index - 1]?.group ? undefined : command.group,
          onSelect: () => {
            if (!editor.isDestroyed && editor.isEditable) insertBlock(editor, command)
          },
        }))
      }
    />
  )
}
