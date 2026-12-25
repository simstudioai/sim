'use client'

import type { RefObject } from 'react'
import type { WorkspaceSummary } from '@/lib/api/contracts/workspaces'
import { ContextMenu } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/workflow-list/components/context-menu/context-menu'

interface WorkspaceContextMenuProps {
  workspace?: WorkspaceSummary | null
  isOpen: boolean
  position: { x: number; y: number }
  menuRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  isPinned: boolean
  onTogglePin: () => void
}

/**
 * A workspace row's menu in the switcher and the organization sidebar: Pin and Open in new tab.
 * Renaming, the logo, leaving and deleting are on the workspace's General settings page.
 */
export function WorkspaceContextMenu({ workspace, ...props }: WorkspaceContextMenuProps) {
  return (
    <ContextMenu
      {...props}
      showPin
      showOpenInNewTab
      onOpenInNewTab={() => {
        if (workspace) window.open(`/workspace/${workspace.id}`, '_blank', 'noopener,noreferrer')
      }}
    />
  )
}
