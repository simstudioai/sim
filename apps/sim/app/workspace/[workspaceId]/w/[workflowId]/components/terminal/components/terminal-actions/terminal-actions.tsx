'use client'

import { memo } from 'react'
import { Button, RowActionsMenu, Tooltip } from '@sim/emcn'
import { ArrowDown, ArrowUp, Download, Trash } from '@sim/emcn/icons'
import { formatShortcut } from '@/lib/core/utils/platform'
import type { SortDirection } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/terminal/types'
import { useTerminalStore } from '@/stores/terminal'

interface TerminalActionsProps {
  /** Whether the workflow has log rows to sort, clear or export. */
  hasEntries: boolean
  sortDirection: SortDirection
  onToggleSort: () => void
  onClear: () => void
  onExport: () => void
  /** Adds the output display toggles while a block's output is open. */
  showOutputOptions: boolean
}

const NO_LOGS_REASON = 'No logs yet'

/**
 * The terminal's one Clear button and one `⋯` menu, shown in whichever header is open: the log
 * list's, or the output panel's while a block is selected. Clicks stay inside, so they never
 * toggle the terminal through the header they sit in.
 */
export const TerminalActions = memo(function TerminalActions({
  hasEntries,
  sortDirection,
  onToggleSort,
  onClear,
  onExport,
  showOutputOptions,
}: TerminalActionsProps) {
  const openOnRun = useTerminalStore((state) => state.openOnRun)
  const setOpenOnRun = useTerminalStore((state) => state.setOpenOnRun)
  const wrapText = useTerminalStore((state) => state.wrapText)
  const setWrapText = useTerminalStore((state) => state.setWrapText)
  const structuredView = useTerminalStore((state) => state.structuredView)
  const setStructuredView = useTerminalStore((state) => state.setStructuredView)

  return (
    <div
      role='presentation'
      className='flex items-center gap-2'
      onClick={(e) => e.stopPropagation()}
    >
      {hasEntries && (
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <Button
              variant='quiet'
              size='icon-sm'
              destructiveHover
              onClick={onClear}
              aria-label='Clear console'
            >
              <Trash className='size-3.5' />
            </Button>
          </Tooltip.Trigger>
          <Tooltip.Content>
            <Tooltip.Shortcut keys={formatShortcut('D')}>Clear console</Tooltip.Shortcut>
          </Tooltip.Content>
        </Tooltip.Root>
      )}
      <RowActionsMenu
        label='Terminal actions'
        actions={() => [
          {
            id: 'sort',
            label: sortDirection === 'desc' ? 'Oldest first' : 'Newest first',
            icon: sortDirection === 'desc' ? ArrowUp : ArrowDown,
            disabled: !hasEntries,
            disabledReason: NO_LOGS_REASON,
            onSelect: onToggleSort,
          },
          {
            id: 'export',
            label: 'Export CSV',
            icon: Download,
            disabled: !hasEntries,
            disabledReason: NO_LOGS_REASON,
            onSelect: onExport,
          },
          showOutputOptions && {
            id: 'structured-view',
            label: 'Structured view',
            checked: structuredView,
            separatorBefore: true,
            onSelect: () => setStructuredView(!structuredView),
          },
          showOutputOptions && {
            id: 'wrap-text',
            label: 'Wrap text',
            checked: wrapText,
            onSelect: () => setWrapText(!wrapText),
          },
          {
            id: 'open-on-run',
            label: 'Open on run',
            checked: openOnRun,
            separatorBefore: !showOutputOptions,
            onSelect: () => setOpenOnRun(!openOnRun),
          },
        ]}
      />
    </div>
  )
})
