'use client'

import { Dialog } from '@sim/emcn/dialog'
import { TextField } from '@sim/emcn/field'
import { readFormText } from '@/app/(product)/_lib/shared/row-links'

interface RenameDialogProps {
  /** What is being renamed; the dialog is open while it is set. */
  target: { id: string; name: string } | null
  /** Names the thing in the title and field, such as "folder". */
  noun: string
  maxLength?: number
  onClose: () => void
  /** Saves the new name; a rejection keeps the dialog open with its message. */
  onRename: (id: string, name: string) => Promise<unknown>
}

/** Renames one named thing: a folder, a table, a chat, a workspace or a knowledge base. */
export function RenameDialog({ target, noun, maxLength, onClose, onRename }: RenameDialogProps) {
  const label = `${noun.charAt(0).toUpperCase()}${noun.slice(1)} name`
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={`Rename ${noun}`}
      confirmLabel='Save'
      onConfirm={async (values) => {
        if (!target) return
        const name = readFormText(values, 'name')
        if (!name) throw new Error(`Enter a ${noun} name.`)
        if (name !== target.name) await onRename(target.id, name)
      }}
    >
      {target && (
        <TextField
          key={target.id}
          label={label}
          placeholder={label}
          name='name'
          required
          maxLength={maxLength}
          defaultValue={target.name}
        />
      )}
    </Dialog>
  )
}
