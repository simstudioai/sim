'use client'

import {
  type ComponentPropsWithoutRef,
  type ComponentType,
  forwardRef,
  Fragment,
  type ReactNode,
} from 'react'
import Link from 'next/link'
import { MoreHorizontal } from '../../icons'
import { isAbsoluteHref } from '../activity-row/activity-row'
import { Chip } from '../chip/chip'
import { Tooltip } from '../tooltip/tooltip'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './dropdown-menu'
import { DropdownMenuEmpty, DropdownMenuStatus } from './menu-status'

/**
 * A record command's slot in the one row-menu order: Pin, Open in new tab, the copies,
 * Download/Export, Share, Duplicate, Rename/Edit, Tags, Move to, Lock, then Delete.
 */
const MENU_ORDER = {
  pin: 0,
  open: 1,
  'copy-link': 2,
  'copy-id': 3,
  export: 4,
  share: 5,
  duplicate: 6,
  rename: 7,
  tags: 8,
  move: 9,
  lock: 10,
  delete: 11,
} as const

type MenuActionKind = keyof typeof MENU_ORDER

interface MenuActionBase {
  /** Render key; defaults to `label`. */
  id?: string
  label: string
  /**
   * The command's slot in the one order, set by the app's shared builders. A row without one
   * keeps its place after the row the caller listed before it.
   */
  kind?: MenuActionKind
  /** Moved last, behind one rule, and tinted red on hover. */
  destructive?: boolean
  disabled?: boolean
  /**
   * Why it's disabled: a tooltip on pointer hover, and part of the row's accessible name. Radix
   * leaves disabled rows out of keyboard navigation, so keyboard focus never reaches the reason.
   */
  disabledReason?: string
  /** A rule above this row, marking a change in what the rows act on. */
  separatorBefore?: boolean
  /** The keyboard shortcut hint drawn at the row's end, e.g. `formatShortcut('C')`. */
  shortcut?: string
}

/** A menu row's mark, one per verb (`sim-styling.md` → "One mark per verb"). */
export type MenuIcon = ComponentType<{ className?: string }>

type MenuActionTarget =
  | {
      onSelect: () => void
      /** A toggled row: drawn with a check when on, so it carries no mark. */
      checked: boolean
      icon?: never
      href?: never
      children?: never
    }
  | ({ icon: MenuIcon } & (
      | {
          /** Takes the menu's select event: `preventDefault()` keeps the menu open. */
          onSelect: (event: Event) => void
          checked?: never
          href?: never
          children?: never
        }
      /** Navigates: a path in place, an absolute URL in a new tab. */
      | { href: string; onSelect?: never; checked?: never; children?: never }
      | {
          /** A submenu's rows. */
          children: MenuActionList
          /** Runs as the submenu opens, to start loading rows it shows a spinner for. */
          onOpen?: () => void
          loading?: boolean
          /** Why the rows didn't load, over a Retry row that runs `onRetry`. */
          error?: string
          onRetry?: () => void
          onSelect?: never
          href?: never
          checked?: never
        }
    ))

/** One command in a menu: the data every row menu, `⋯` and context menu renders. */
export type MenuAction = MenuActionBase & MenuActionTarget

/** A plain command row (a mark and `onSelect`), the shape the app's shared verb builders return. */
export type MenuCommand = MenuActionBase & {
  icon: MenuIcon
  onSelect: () => void
  checked?: never
  href?: never
  children?: never
}

/** Rows, where a falsy entry is a row the caller left out (`canEdit && renameAction(…)`). */
type MenuActionList = readonly (MenuAction | false | null | undefined)[]

/** A function is called only when the menu opens, so a closed row in a long list builds none. */
export type MenuActions = MenuActionList | (() => MenuActionList)

/** Stable-sorts by kind (unkinded rows ride with the row before them), destructive last. */
function orderActions(list: MenuActionList): MenuAction[] {
  let rank = -1
  const actions = list.filter((action): action is MenuAction => Boolean(action))
  const ranked = actions.map((action, index) => {
    if (action.kind) rank = MENU_ORDER[action.kind]
    return { action, rank, index }
  })
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index)
  const rows = ranked.map(({ action }) => action)
  return [...rows.filter((action) => !action.destructive), ...rows.filter((a) => a.destructive)]
}

function MenuActionRow({ action }: { action: MenuAction }) {
  const label = (
    <>
      {action.icon && <action.icon />}
      {action.label}
      {action.shortcut && <DropdownMenuShortcut>{action.shortcut}</DropdownMenuShortcut>}
    </>
  )

  const reason = action.disabled ? action.disabledReason : undefined
  const ariaLabel = reason ? `${action.label} — ${reason}` : undefined

  if (action.children !== undefined) {
    const trigger = (
      <DropdownMenuSubTrigger disabled={action.disabled} aria-label={ariaLabel}>
        {label}
      </DropdownMenuSubTrigger>
    )
    return (
      <DropdownMenuSub onOpenChange={(open) => open && action.onOpen?.()}>
        {reason ? withReasonTooltip(trigger, reason) : trigger}
        <DropdownMenuSubContent>
          <DropdownMenuStatus
            loading={action.loading}
            error={action.error}
            onRetry={action.onRetry}
          >
            <MenuActionItems actions={action.children} />
          </DropdownMenuStatus>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    )
  }

  const variant = action.destructive ? 'destructive' : undefined
  const link = action.href !== undefined && !action.disabled ? action.href : undefined
  const item =
    action.checked !== undefined ? (
      <DropdownMenuCheckboxItem
        checked={action.checked}
        disabled={action.disabled}
        aria-label={ariaLabel}
        onSelect={action.onSelect}
      >
        {action.label}
      </DropdownMenuCheckboxItem>
    ) : link !== undefined ? (
      <DropdownMenuItem asChild variant={variant}>
        {isAbsoluteHref(link) ? (
          <a href={link} target='_blank' rel='noopener noreferrer'>
            {label}
          </a>
        ) : (
          <Link href={link} prefetch={false}>
            {label}
          </Link>
        )}
      </DropdownMenuItem>
    ) : (
      <DropdownMenuItem
        onSelect={action.onSelect}
        disabled={action.disabled}
        aria-label={ariaLabel}
        variant={variant}
      >
        {label}
      </DropdownMenuItem>
    )

  return reason ? withReasonTooltip(item, reason) : item
}

/** A disabled row states why in a tooltip; the span takes the hover the disabled row refuses. */
function withReasonTooltip(row: ReactNode, reason: string) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <span className='block'>{row}</span>
      </Tooltip.Trigger>
      <Tooltip.Content>{reason}</Tooltip.Content>
    </Tooltip.Root>
  )
}

/**
 * The one renderer for a menu's {@link MenuAction} rows, inside any `DropdownMenuContent` or
 * `DropdownMenuSubContent`: rows in the one order, destructive rows last behind one rule, a
 * disabled row's reason in its hover tooltip and accessible name, `href` rows as links.
 */
export function MenuActionItems({ actions }: { actions: MenuActions }) {
  const rows = orderActions(typeof actions === 'function' ? actions() : actions)
  if (rows.length === 0) return <DropdownMenuEmpty>No actions available</DropdownMenuEmpty>
  return rows.map((action, index) => (
    <Fragment key={action.id ?? action.label}>
      {index > 0 &&
        (action.separatorBefore || (action.destructive && !rows[index - 1].destructive)) && (
          <DropdownMenuSeparator />
        )}
      <MenuActionRow action={action} />
    </Fragment>
  ))
}

interface RowActionsTriggerProps extends ComponentPropsWithoutRef<'button'> {
  /** Accessible label, e.g. `Actions for Deploy key`. */
  'aria-label': string
  /** `end` when the `⋯` ends a row or header: its glyph sits on the content's end edge (see `Chip`). */
  edge?: 'start' | 'end'
}

/**
 * The one `⋯` trigger: a 24px icon chip, its label as its tooltip. Compose it as the
 * `DropdownMenuTrigger` child of a menu whose rows {@link RowActionsMenu} cannot express
 * (per-account groups, a search field); open that menu with `align='end' width='menu'`.
 */
export const RowActionsTrigger = forwardRef<HTMLButtonElement, RowActionsTriggerProps>(
  (props, ref) => <Chip ref={ref} iconOnly size='sm' leftIcon={MoreHorizontal} {...props} />
)
RowActionsTrigger.displayName = 'RowActionsTrigger'

interface RowActionsMenuProps {
  /** Accessible label for the trigger, e.g. `Actions for Deploy key`. */
  label: string
  actions: MenuActions
  /**
   * Runs as the closed menu hands focus back. A Rename that edits a name in place starts here,
   * after the menu has let go of focus, and calls `event.preventDefault()` so its field keeps it.
   */
  onCloseAutoFocus?: (event: Event) => void
  /** Runs as the menu opens and closes, for a row that loads a command only while it is open. */
  onOpenChange?: (open: boolean) => void
  /** `end` when the `⋯` ends a row or header, as on {@link RowActionsTrigger}. */
  edge?: 'start' | 'end'
}

/** The one trailing `⋯` menu: {@link RowActionsTrigger} over {@link MenuActionItems}, end-aligned. */
export function RowActionsMenu({
  label,
  actions,
  onCloseAutoFocus,
  onOpenChange,
  edge,
}: RowActionsMenuProps) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <RowActionsTrigger aria-label={label} edge={edge} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' width='menu' onCloseAutoFocus={onCloseAutoFocus}>
        <MenuActionItems actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
