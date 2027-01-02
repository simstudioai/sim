/**
 * The shared record commands every row, context and `⋯` menu builds from: each carries its one
 * label, its one mark and its `kind`, so `MenuActionItems` puts it in the one order.
 */

import { type MenuAction, type MenuCommand, toast, writeTextToClipboard } from '@sim/emcn'
import {
  ArrowUpRight,
  Ban,
  Circle,
  Download,
  Duplicate,
  FolderInput,
  Link,
  Lock,
  Pencil,
  Pin,
  PinOff,
  TagIcon,
  Trash,
  Unlock,
  UserPlus,
} from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import {
  moveDestinationActions,
  type MoveOptionNode,
} from '@/app/workspace/[workspaceId]/components/folders/move-options'
import { selectionActionLabel } from '@/app/workspace/[workspaceId]/components/resource/selection-label'

const logger = createLogger('RowActions')

interface ActionState {
  disabled?: boolean
  disabledReason?: string
}

interface CountedActionState extends ActionState {
  /** How many rows the command acts on; above one the label counts them (`Delete 3 items`). */
  count?: number
}

type Select = () => void

/**
 * A page's make/add command (`Upload`, `New folder`): one list feeds both the control bar's chips
 * and the empty-space context menu, so the two never disagree about what is offered or blocked.
 */
export type PageAction = MenuCommand & {
  /** Runs on hover or focus of the bar's chip, to start loading what `onSelect` opens. */
  onPrefetch?: () => void
}

/** A command's state from why it is blocked (an edit pause, a lock): enabled when there is no reason. */
export function disabledBy(reason: string | undefined): ActionState {
  return { disabled: Boolean(reason), disabledReason: reason }
}

export function pinAction(onSelect: Select, pinned: boolean): MenuCommand {
  return {
    id: 'pin',
    kind: 'pin',
    label: pinned ? 'Unpin' : 'Pin',
    icon: pinned ? PinOff : Pin,
    onSelect,
  }
}

/** Open, or another open verb (`Open workflow`, `Open source`), for a row a click doesn't open. */
export function openAction(onSelect: Select, label = 'Open', state?: ActionState): MenuCommand {
  return { id: `open:${label}`, kind: 'open', label, icon: ArrowUpRight, onSelect, ...state }
}

/** Open as a link (`Open workspace`, `Open secrets`): a path in place, an absolute URL in a new tab. */
export function openLinkAction(href: string, label = 'Open', state?: ActionState): MenuAction {
  return { id: `open:${label}`, kind: 'open', label, icon: ArrowUpRight, href, ...state }
}

/** `Setup guide`: an integration's setup docs, in a new tab. */
export function setupGuideAction(url: string): MenuCommand {
  return openAction(() => window.open(url, '_blank', 'noopener,noreferrer'), 'Setup guide')
}

export function openInNewTabAction(onSelect: Select): MenuCommand {
  return openAction(onSelect, 'Open in new tab')
}

/** Copy link, or another copied link (`Copy invite link`). */
export function copyLinkAction(
  onSelect: Select,
  state?: ActionState,
  label = 'Copy link'
): MenuCommand {
  return { id: 'copy-link', kind: 'copy-link', label, icon: Link, onSelect, ...state }
}

/**
 * Copies `value` and toasts the outcome in the one copy shape: `ID copied` / `Couldn't copy ID`
 * for `what = 'ID'`, `Link copied` / `Couldn't copy link` for `'link'`. Resolves whether it worked.
 */
export async function copyWithToast(value: string, what: string): Promise<boolean> {
  try {
    await writeTextToClipboard(value)
  } catch (error) {
    logger.warn('Copy to clipboard failed', { what, error })
    toast.error(`Couldn't copy ${what}`)
    return false
  }
  toast.success(`${what.charAt(0).toUpperCase()}${what.slice(1)} copied`)
  return true
}

/** Copies a record's ID and toasts the outcome: what every Copy ID command runs. */
export function copyRecordId(id: string): void {
  void copyWithToast(id, 'ID')
}

/** Copy ID, or another copied value (`Copy content`, `Copy name`). */
export function copyIdAction(onSelect: Select, label = 'Copy ID'): MenuCommand {
  return { id: `copy-id:${label}`, kind: 'copy-id', label, icon: Duplicate, onSelect }
}

/** Export, or another export verb (`Export CSV`). */
export function exportAction(
  onSelect: Select,
  { count = 1, label = 'Export', ...state }: CountedActionState & { label?: string } = {}
): MenuCommand {
  return {
    id: 'export',
    kind: 'export',
    label: selectionActionLabel(label, count),
    icon: Download,
    onSelect,
    ...state,
  }
}

export function downloadAction(onSelect: Select, state?: CountedActionState): MenuCommand {
  return exportAction(onSelect, { ...state, label: 'Download' })
}

export function shareAction(onSelect: Select, state?: ActionState): MenuCommand {
  return { id: 'share', kind: 'share', label: 'Share', icon: UserPlus, onSelect, ...state }
}

export function duplicateAction(
  onSelect: Select,
  { count = 1, ...state }: CountedActionState = {}
): MenuCommand {
  return {
    id: 'duplicate',
    kind: 'duplicate',
    label: selectionActionLabel('Duplicate', count),
    icon: Duplicate,
    onSelect,
    ...state,
  }
}

export function renameAction(onSelect: Select, state?: ActionState): MenuCommand {
  return editAction(onSelect, state, 'Rename')
}

/** Edit, or another edit verb (`Edit cell`), in Rename's slot. */
export function editAction(onSelect: Select, state?: ActionState, label = 'Edit'): MenuCommand {
  return { id: `rename:${label}`, kind: 'rename', label, icon: Pencil, onSelect, ...state }
}

export function tagsAction(onSelect: Select, state?: ActionState): MenuCommand {
  return { id: 'tags', kind: 'tags', label: 'Tags', icon: TagIcon, onSelect, ...state }
}

/** Move to, over the folder tree; nothing when there is nowhere to move. */
export function moveToAction(
  options: readonly MoveOptionNode[] | undefined,
  onMove: ((value: string) => void) | undefined,
  { count = 1, ...state }: CountedActionState = {}
): MenuAction | null {
  if (!onMove || !options?.length) return null
  return {
    id: 'move',
    kind: 'move',
    label: selectionActionLabel('Move', count, 'Move to'),
    icon: FolderInput,
    children: moveDestinationActions(options, onMove),
    ...state,
  }
}

export function lockAction(onSelect: Select, locked: boolean, state?: ActionState): MenuCommand {
  return {
    id: 'lock',
    kind: 'lock',
    label: locked ? 'Unlock' : 'Lock',
    icon: locked ? Unlock : Lock,
    onSelect,
    ...state,
  }
}

/** Enable or Disable (`Enable 3 items`): `Circle` to enable, `Ban` to disable. */
export function toggleEnabledAction(
  { enable, label = enable ? 'Enable' : 'Disable' }: { enable: boolean; label?: string },
  onSelect: Select,
  state?: ActionState
): MenuCommand {
  return {
    id: 'toggle-enabled',
    label,
    icon: enable ? Circle : Ban,
    onSelect,
    ...state,
  }
}

/** Delete, or another removing verb (`Remove`, `Revoke`): `Trash`, last behind the rule. */
export function deleteAction(
  onSelect: Select,
  { count = 1, label = 'Delete', ...state }: CountedActionState & { label?: string } = {}
): MenuCommand {
  return {
    id: 'delete',
    kind: 'delete',
    label: selectionActionLabel(label, count),
    icon: Trash,
    destructive: true,
    onSelect,
    ...state,
  }
}
