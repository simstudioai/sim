import type { ComponentType, MouseEvent } from 'react'
import { Button } from '@sim/emcn'

interface CardRowAction {
  /** The tooltip and accessible label (`Add condition`, `Move up`, `Delete metric`). */
  label: string
  icon: ComponentType<{ className?: string }>
  onClick: () => void
  /** Unavailable for this row (the last item, the else branch); the button stays visible. */
  disabled?: boolean
  /** Why it's unavailable, shown as its tooltip while `disabled`. */
  disabledReason?: string
  /** Delete: quiet at rest, the error tint only on hover. */
  destructive?: boolean
  /** A right-click menu with more of the same action (remove every tool from one MCP server). */
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void
}

interface CardRowActionsProps {
  /** From `useCardRowEditing`: every action disables with this reason (locked, offline). */
  blockedReason: string | undefined
  actions: CardRowAction[]
}

/**
 * A sub-block card row's Add, Move and Delete controls: quiet 24px icon buttons
 * pulled into the title bar so they never grow it. The caller leaves the whole
 * set out when `useCardRowEditing` says `hidden` (a preview, a viewer).
 */
export function CardRowActions({ blockedReason, actions }: CardRowActionsProps) {
  return (
    <div className='flex shrink-0 items-center gap-2'>
      {actions.map(
        ({ label, icon: Icon, onClick, disabled, disabledReason, destructive, onContextMenu }) => (
          <Button
            key={label}
            variant='quiet'
            size='icon-sm'
            aria-label={label}
            onClick={onClick}
            onContextMenu={blockedReason || disabled ? undefined : onContextMenu}
            disabled={Boolean(blockedReason) || Boolean(disabled)}
            disabledReason={blockedReason ?? (disabled ? disabledReason : undefined)}
            destructiveHover={destructive}
            className='-my-1'
          >
            <Icon className='size-3.5' />
          </Button>
        )
      )}
    </div>
  )
}
