import {
  chipVariants,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  MoreHorizontal,
  Tooltip,
} from '@sim/emcn'

export interface RowAction {
  label: string
  onSelect: () => void
  /** Renders in the error color (e.g. Delete). */
  destructive?: boolean
  disabled?: boolean
  /** Hover tooltip on the item (e.g. why it's disabled) — mirrors `SettingsAction.tooltip`. */
  tooltip?: string
}

interface RowActionsMenuProps {
  /** Accessible label for the trigger, e.g. `API key actions`. */
  label: string
  actions: RowAction[]
}

/**
 * Canonical trailing `...` actions menu for a settings list row. Mirrors the
 * Teammates / Secrets / API-key row menus so every list row behaves identically.
 * The trigger hovers to `--surface-active`, like the sidebar row's `...`, so it
 * reads one step above the hovered row it sits on.
 *
 * An action with a `tooltip` gets its item wrapped in a plain span tooltip
 * trigger (the settings-header chip pattern) — a disabled item is
 * `pointer-events-none`, so the wrapper is what keeps hover working.
 *
 * A disabled item's tooltip also folds into its accessible name, because Radix
 * skips disabled items in a menu's roving focus: without this the explanation
 * would reach pointer users only, and assistive tech would announce a dead
 * "Remove" with no reason attached.
 */
export function RowActionsMenu({ label, actions }: RowActionsMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type='button'
          aria-label={label}
          className={cn(chipVariants(), 'hover-hover:bg-[var(--surface-active)]')}
        >
          <MoreHorizontal className='size-4 shrink-0 text-[var(--text-icon)]' />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' width='menu'>
        {actions.map((action) => {
          const item = (
            <DropdownMenuItem
              key={action.label}
              onSelect={action.onSelect}
              disabled={action.disabled}
              aria-label={
                action.disabled && action.tooltip
                  ? `${action.label} — ${action.tooltip}`
                  : undefined
              }
              variant={action.destructive ? 'destructive' : undefined}
            >
              {action.label}
            </DropdownMenuItem>
          )
          return action.tooltip ? (
            <Tooltip.Root key={action.label}>
              <Tooltip.Trigger asChild>
                <span className='block'>{item}</span>
              </Tooltip.Trigger>
              <Tooltip.Content>{action.tooltip}</Tooltip.Content>
            </Tooltip.Root>
          ) : (
            item
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
