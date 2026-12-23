'use client'

import { memo } from 'react'
import { PositionedMenu } from '@sim/emcn'
import { FolderPlus, Plus } from '@sim/emcn/icons'

interface KnowledgeListContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onAddKnowledgeBase?: () => void
  onAddFolder?: () => void
  disableAddFolder?: boolean
}

/**
 * Context menu component for the knowledge base list page.
 * Displays the create actions when right-clicking on empty space.
 */
export const KnowledgeListContextMenu = memo(function KnowledgeListContextMenu({
  isOpen,
  position,
  onClose,
  onAddKnowledgeBase,
  onAddFolder,
  disableAddFolder = false,
}: KnowledgeListContextMenuProps) {
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      actions={() => [
        onAddFolder && {
          label: 'New folder',
          icon: FolderPlus,
          disabled: disableAddFolder,
          onSelect: onAddFolder,
        },
        onAddKnowledgeBase && {
          label: 'New knowledge base',
          icon: Plus,
          onSelect: onAddKnowledgeBase,
        },
      ]}
    />
  )
})
