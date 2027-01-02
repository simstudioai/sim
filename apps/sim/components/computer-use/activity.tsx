'use client'

import { Chip, toast, Tooltip } from '@sim/emcn'
import { formatShortcut } from '@/lib/core/utils/platform'
import { getDesktopBridge } from '@/lib/desktop'
import { useComputerUseStatus } from '@/hooks/use-computer-use-status'

const ACTION_LABELS: Record<string, string> = {
  status: 'Checking permissions',
  list_apps: 'Finding apps',
  get_app_state: 'Reading',
  activate_app: 'Bringing app forward',
  click: 'Clicking',
  type_text: 'Typing',
  input_sequence: 'Entering text and keys',
  press_key: 'Pressing keys',
  scroll: 'Scrolling',
  drag: 'Dragging',
  set_value: 'Editing',
  perform_action: 'Interacting',
  batch: 'Running steps',
  app_command: 'Working with app data',
}

/** Remains visible while a native action is active, even if the permission group or device access revokes it. */
export function ComputerUseActivity() {
  const { activeAction: activity } = useComputerUseStatus()
  if (!activity) return null
  const status = (
    <span className='truncate'>
      Computer use · {activity.appName ?? 'Mac app'} · {ACTION_LABELS[activity.action] ?? 'Working'}
    </span>
  )
  return (
    <div
      role='status'
      aria-live='polite'
      className='mb-2 flex cursor-default items-center justify-between gap-3 rounded-lg bg-[var(--surface-3)] px-3 py-2 text-sm'
    >
      {activity.bundleId ? (
        <Tooltip.Root>
          <Tooltip.Trigger asChild>{status}</Tooltip.Trigger>
          <Tooltip.Content>{activity.bundleId}</Tooltip.Content>
        </Tooltip.Root>
      ) : (
        status
      )}
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <Chip
            aria-keyshortcuts={activity.stopShortcutAvailable ? 'Meta+Shift+Escape' : undefined}
            rightAdornment={
              activity.stopShortcutAvailable ? (
                <span aria-hidden='true'>
                  <kbd>{formatShortcut('Esc', { shift: true })}</kbd>
                </span>
              ) : undefined
            }
            onClick={(event) => {
              event.stopPropagation()
              void getDesktopBridge()
                ?.computerUse?.cancel()
                .catch(() => toast.error("Couldn't stop computer use"))
            }}
          >
            Stop
          </Chip>
        </Tooltip.Trigger>
        <Tooltip.Content>
          {activity.stopShortcutAvailable ? (
            <Tooltip.Shortcut keys={formatShortcut('Esc', { shift: true })}>
              Stop computer use
            </Tooltip.Shortcut>
          ) : (
            'Stop computer use'
          )}
        </Tooltip.Content>
      </Tooltip.Root>
    </div>
  )
}
