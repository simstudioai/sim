import type { ComponentType, ReactNode } from 'react'
import { Chip, Tooltip } from '@sim/emcn-legacy'
import { Mic } from '@sim/emcn-legacy/icons'

/** A button in a meetings page's header. */
export interface MeetingAction {
  id: string
  text: string
  icon: ComponentType<{ className?: string }>
  variant?: 'primary'
  active?: boolean
  disabled?: boolean
  /** Why it is disabled. */
  tooltip?: string
  onSelect: () => void
}

function HeaderAction({ action }: { action: MeetingAction }) {
  const chip = (
    <Chip
      variant={action.variant}
      active={action.active}
      leftIcon={action.icon}
      disabled={action.disabled}
      onClick={action.onSelect}
    >
      {action.text}
    </Chip>
  )
  if (!action.tooltip) return chip
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild tabIndex={action.disabled ? 0 : undefined}>
        <span className='inline-flex'>{chip}</span>
      </Tooltip.Trigger>
      <Tooltip.Content>{action.tooltip}</Tooltip.Content>
    </Tooltip.Root>
  )
}

interface MeetingsHeaderProps {
  /** The page's place: Meetings, or a way back to it and the meeting's title. */
  children: ReactNode
  /** What sits between the title and the buttons. */
  aside?: ReactNode
  actions?: readonly MeetingAction[]
}

/** The row above a meetings page: its mark, its place, and its buttons. */
export function MeetingsHeader({ children, aside, actions = [] }: MeetingsHeaderProps) {
  return (
    <header className='flex h-[48px] shrink-0 items-center gap-2 border-[var(--border)] border-b px-4'>
      <Mic className='size-[14px] shrink-0 text-[var(--text-icon)]' />
      <div className='flex min-w-0 flex-1 items-center gap-1 text-[var(--text-body)] text-sm'>
        {children}
      </div>
      {aside}
      {actions.length > 0 && (
        <div className='flex shrink-0 items-center gap-1'>
          {actions.map((action) => (
            <HeaderAction key={action.id} action={action} />
          ))}
        </div>
      )}
    </header>
  )
}
