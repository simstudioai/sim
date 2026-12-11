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
    title = 'Delete items'
  } else {
    title = 'Delete workspace'
  }

  const buildDescriptionSegments = (): ChipConfirmTextSegment[] => {
    if (itemType === 'workflow') {
      const warning = {
        text: isMultiple
          ? 'Their APIs, chats, schedules, and triggers will stop working.'
          : 'Its API, chat, schedules, and triggers will stop working.',
        error: true,
      }
      const restoreNote = isMultiple
        ? ' Past runs stay in Logs. You can restore them from Recently Deleted in Settings, but must redeploy them.'
        : ' Past runs stay in Logs. You can restore it from Recently Deleted in Settings, but must redeploy it.'
      if (isMultiple) {
        return [
          'Delete ',
          { text: displayNames.join(', '), bold: true },
          '? ',
          warning,
          restoreNote,
        ]
      }
      if (isSingle && displayNames.length > 0) {
        return ['Delete ', { text: displayNames[0], bold: true }, '? ', warning, restoreNote]
      }
      return ['Delete this workflow? ', warning, restoreNote]
    }

    if (itemType === 'folder') {
      if (isMultiple) {
        return [
          'Delete ',
          { text: displayNames.join(', '), bold: true },
          '? ',
          {
            text: 'Everything inside these folders will be deleted too.',
            error: true,
          },
        ]
      }
      const warning = {
        text: 'Everything inside will be deleted too.',
        error: true,
      }
      if (isSingle && displayNames.length > 0) {
        return ['Delete ', { text: displayNames[0], bold: true }, '? ', warning]
      }
      return ['Delete this folder? ', warning]
    }

    if (itemType === 'task') {
      if (isMultiple) {
        return ['Delete ', { text: `${displayNames.length} chats`, bold: true }, '?']
      }
      if (isSingle && displayNames.length > 0) {
        return ['Delete ', { text: displayNames[0], bold: true }, '?']
      }
      return ['Delete this chat?']
    }

    if (itemType === 'mixed') {
      const warning = {
        text: 'Everything inside the selected folders will be deleted too.',
        error: true,
      }
      if (displayNames.length > 0) {
        return ['Delete ', { text: displayNames.join(', '), bold: true }, '? ', warning]
      }
      return ['Delete the selected items? ', warning]
    }

    const workspaceWarning = {
      text: 'All its workflows, tables, files, logs, and knowledge bases will be permanently deleted.',
      error: true,
    }
    if (isSingle && displayNames.length > 0) {
      return ['Delete ', { text: displayNames[0], bold: true }, '? ', workspaceWarning]
    }
    return ['Delete this workspace? ', workspaceWarning]
  }

  const handleClose = () => {
    setConfirmationText('')
    onClose()
  }

  return (
    <ChipConfirmModal
      open={isOpen}
      onOpenChange={handleClose}
      srTitle={title}
      title={title}
      defaultAction={defaultAction}
      text={[
        ...buildDescriptionSegments(),
        ' ',
        RESTORABLE_TYPES.has(itemType)
          ? `You can restore ${isMultiple || itemType === 'mixed' ? 'them' : 'it'} from Recently deleted in Settings.`
          : 'This cannot be undone.',
      ]}
      confirm={{
        label: 'Delete',
        onClick: onConfirm,
        pending: isDeleting,
        pendingLabel: 'Deleting...',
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
