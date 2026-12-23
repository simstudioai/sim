'use client'

import { useState } from 'react'
import { ChipConfirmModal, type ChipConfirmTextSegment, ChipModalField } from '@sim/emcn'

interface DeleteModalProps {
  /**
   * Whether the modal is open
   */
  isOpen: boolean
  /**
   * Callback when modal should close
   */
  onClose: () => void
  /**
   * Callback when delete is confirmed
   */
  onConfirm: () => void
  /**
   * Whether the delete operation is in progress
   */
  isDeleting: boolean
  /**
   * Type of item being deleted
   * - 'mixed' is used when both workflows and folders are selected
   */
  itemType: 'workflow' | 'folder' | 'workspace' | 'mixed' | 'task'
  /**
   * Name(s) of the item(s) being deleted (optional, for display)
   * Can be a single name or an array of names for multiple items
   */
  itemName?: string | string[]
}

/** Item types that land in Recently Deleted and can be restored from Settings. */
const RESTORABLE_TYPES = new Set<string>(['workflow', 'folder', 'mixed', 'task'])

/**
 * Reusable delete confirmation modal for workflow, folder, and workspace items.
 * Displays a warning message and confirmation buttons.
 *
 * @param props - Component props
 * @returns Delete confirmation modal
 */
export function DeleteModal({
  isOpen,
  onClose,
  onConfirm,
  isDeleting,
  itemType,
  itemName,
}: DeleteModalProps) {
  const [confirmationText, setConfirmationText] = useState('')
  const [prevIsOpen, setPrevIsOpen] = useState(false)

  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen)
    if (isOpen) {
      setConfirmationText('')
    }
  }

  const isMultiple = Array.isArray(itemName) && itemName.length > 1
  const isSingle = !isMultiple

  const displayNames = Array.isArray(itemName) ? itemName : itemName ? [itemName] : []

  const isWorkspace = itemType === 'workspace'
  const workspaceName = isWorkspace && displayNames.length > 0 ? displayNames[0] : ''
  const isConfirmed = !isWorkspace || confirmationText === workspaceName
  const defaultAction = isWorkspace
    ? 'none'
    : isSingle && itemType === 'task'
      ? 'confirm'
      : 'dismiss'

  let title = ''
  if (itemType === 'workflow') {
    title = isMultiple ? 'Delete workflows' : 'Delete workflow'
  } else if (itemType === 'folder') {
    title = isMultiple ? 'Delete folders' : 'Delete folder'
  } else if (itemType === 'task') {
    title = isMultiple ? 'Delete chats' : 'Delete chat'
  } else if (itemType === 'mixed') {
    title = 'Delete selected'
  } else {
    title = 'Delete workspace'
  }

  const names = displayNames.length > 0 ? { text: displayNames.join(', '), bold: true } : null

  /** Only the consequence: the title already asks the question. */
  const buildConsequence = (): ChipConfirmTextSegment[] => {
    if (itemType === 'workflow') {
      if (!names) return ['Its API, chat, schedules, and triggers stop working']
      return isMultiple
        ? ['The APIs, chats, schedules, and triggers of ', names, ' stop working']
        : [names, "'s API, chat, schedules, and triggers stop working"]
    }
    if (itemType === 'folder') {
      return names
        ? ['Everything inside ', names, ' is deleted too']
        : ['Everything inside is deleted too']
    }
    if (itemType === 'mixed') {
      return names
        ? [names, ' are deleted, along with everything inside the selected folders']
        : ['Everything inside the selected folders is deleted too']
    }
    if (itemType === 'task') {
      if (isMultiple) {
        return [{ text: `${displayNames.length} chats`, bold: true }, ' are deleted']
      }
      return names ? [names, ' is deleted'] : []
    }
    if (itemType === 'workspace') {
      return ['All its workflows, tables, files, logs, and knowledge bases are permanently deleted']
    }
    return []
  }

  const consequence = buildConsequence()

  const handleClose = () => {
    setConfirmationText('')
    onClose()
  }

  return (
    <ChipConfirmModal
      open={isOpen}
      onOpenChange={handleClose}
      title={title}
      defaultAction={defaultAction}
      text={[
        ...consequence,
        ...(consequence.length > 0 ? ['. '] : []),
        RESTORABLE_TYPES.has(itemType)
          ? `You can restore ${isMultiple || itemType === 'mixed' ? 'them' : 'it'} from Recently deleted in Settings${itemType === 'workflow' ? ', then redeploy' : ''}`
          : 'This cannot be undone',
      ]}
      confirm={{
        label: 'Delete',
        onClick: () => {
          onConfirm()
        },
        pending: isDeleting,
        pendingLabel: 'Deleting…',
        disabled: !isConfirmed,
      }}
    >
      {isWorkspace && workspaceName && (
        <ChipModalField
          type='input'
          title={
            <span>
              Type&nbsp;
              <span className='text-[var(--text-primary)]'>{workspaceName}</span>
              &nbsp;to confirm
            </span>
          }
          value={confirmationText}
          onChange={setConfirmationText}
          placeholder={workspaceName}
        />
      )}
    </ChipConfirmModal>
  )
}
