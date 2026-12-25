import { ChipConfirmModal } from '@sim/emcn'

interface UnsavedChangesModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Confirmed discard: abandon edits and continue (navigate away / close). */
  onDiscard: () => void
}

/** The one confirmation before discarding unsaved edits, so every surface shares its copy. */
export function UnsavedChangesModal({ open, onOpenChange, onDiscard }: UnsavedChangesModalProps) {
  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={onOpenChange}
      title='Unsaved changes'
      text='Unsaved changes are lost'
      dismissLabel='Keep editing'
      confirm={{ label: 'Discard changes', onClick: onDiscard }}
    />
  )
}
