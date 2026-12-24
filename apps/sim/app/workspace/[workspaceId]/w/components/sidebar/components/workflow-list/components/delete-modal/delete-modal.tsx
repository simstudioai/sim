'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipModalField } from '@sim/emcn'
import { deleteTitle } from '@/app/workspace/[workspaceId]/components/resource/selection-label'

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

const ITEM_NOUNS: Record<DeleteModalProps['itemType'], { one: string; many: string }> = {
  workflow: { one: 'workflow', many: 'workflows' },
  folder: { one: 'folder', many: 'folders' },
  task: { one: 'chat', many: 'chats' },
  workspace: { one: 'workspace', many: 'workspaces' },
  mixed: { one: 'item', many: 'items' },
}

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

  const title = deleteTitle(
    Math.max(displayNames.length, 1),
    displayNames[0] ?? ITEM_NOUNS[itemType].one,
    ITEM_NOUNS[itemType].many
  )

  /** Only the consequence: the title already names what is deleted. */
  const buildConsequence = (): string | null => {
    if (itemType === 'workflow') {
      return isMultiple
        ? 'Their APIs, chats, schedules, and triggers stop working'
        : 'Its API, chat, schedules, and triggers stop working'
    }
    if (itemType === 'folder') {
      return isMultiple
        ? 'Everything inside them is deleted too'
        : 'Everything inside it is deleted too'
    }
    if (itemType === 'mixed') return 'Everything inside the selected folders is deleted too'
    if (itemType === 'workspace') {
      return 'All its workflows, tables, files, logs, and knowledge bases are permanently deleted'
    }
    return null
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
        consequence && `${consequence}. `,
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
