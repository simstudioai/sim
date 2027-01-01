'use client'

import { Chip, ChipLink, isAbsoluteHref, type MenuAction, RowActionsMenu } from '@sim/emcn'

/** A settings row's command: a {@link MenuAction} that may be the row's one visible next step. */
export type RowAction = MenuAction & {
  /**
   * The row's one visible next step in `SettingsRowActions` (Reconnect, Edit); never
   * destructive. Every other action sits in the ⋯.
   */
  primary?: boolean
  /** A primary action that shows and hides part of its row, announced as its open state. */
  expanded?: boolean
}

interface SettingsRowActionsProps {
  actions: RowAction[]
  /** What the row is, for the accessible names (`Resend invite for ada@example.com`). */
  subject: string
}

/**
 * A read-only row's actions, one rule app-wide: the action marked `primary` (non-destructive,
 * at most one) shows as a quiet bordered button for the row's next step, and every other action
 * goes in one trailing ⋯, destructive ones last behind a rule. A disabled primary shows its
 * reason through the chip's `disabledReason`.
 */
export function SettingsRowActions({ actions, subject }: SettingsRowActionsProps) {
  const primary = actions.find((action) => action.primary && !action.destructive)
  const rest = actions.filter((action) => action !== primary)
  return (
    <>
      {primary && <RowPrimaryAction action={primary} subject={subject} />}
      {rest.length > 0 && (
        <RowActionsMenu label={`Actions for ${subject}`} actions={rest} edge='end' />
      )}
    </>
  )
}

interface RowPrimaryActionProps {
  action: RowAction
  subject: string
}

/** A row's one visible quiet button, named for its subject. */
export function RowPrimaryAction({ action, subject }: RowPrimaryActionProps) {
  const ariaLabel = `${action.label} for ${subject}`
  return action.href !== undefined && !action.disabled ? (
    <ChipLink
      variant='border-shadow'
      href={action.href}
      prefetch={false}
      aria-label={ariaLabel}
      leftIcon={action.icon}
      {...(isAbsoluteHref(action.href) ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
    >
      {action.label}
    </ChipLink>
  ) : (
    <Chip
      variant='border-shadow'
      disabled={action.disabled}
      disabledReason={action.disabledReason}
      onClick={(event) => action.onSelect?.(event.nativeEvent)}
      aria-label={ariaLabel}
      aria-expanded={action.expanded}
      leftIcon={action.icon}
    >
      {action.label}
    </Chip>
  )
}
