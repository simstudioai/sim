import type { ComponentType, ReactNode } from 'react'
import { Button, Tooltip } from '@sim/emcn'
import { SelectAll } from '@sim/emcn/icons'

interface CanvasToolbarButtonProps {
  label: string
  icon: ComponentType<{ className?: string }>
  onClick: () => void
  shortcut?: string
  disabled?: boolean
  /** Why the button is disabled; shown as its tooltip in place of the label. */
  disabledReason?: string
}

export function CanvasToolbarButton({
  label,
  icon: Icon,
  shortcut,
  disabled,
  disabledReason,
  onClick,
}: CanvasToolbarButtonProps) {
  if (disabled && disabledReason) {
    return (
      <Button
        aria-label={label}
        variant='quiet'
        size='icon'
        className='pointer-coarse:size-11'
        disabled
        disabledReason={disabledReason}
        onClick={onClick}
      >
        <Icon className='size-3.5' />
      </Button>
    )
  }
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <Button
          aria-label={label}
          variant='quiet'
          size='icon'
          className='pointer-coarse:size-11'
          disabled={disabled}
          onClick={onClick}
        >
          <Icon className='size-3.5' />
        </Button>
      </Tooltip.Trigger>
      <Tooltip.Content side='top'>
        {shortcut ? <Tooltip.Shortcut keys={shortcut}>{label}</Tooltip.Shortcut> : label}
      </Tooltip.Content>
    </Tooltip.Root>
  )
}

interface CanvasToolbarProps {
  children: ReactNode
  fitLabel: string
  fitShortcut?: string
  onFit: () => void
}

export function CanvasToolbar({ children, fitLabel, fitShortcut, onFit }: CanvasToolbarProps) {
  return (
    <div
      role='group'
      aria-label='Canvas controls'
      className='absolute bottom-3 left-3 z-10 flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-1'
    >
      {children}
      <div aria-hidden className='mx-1 h-5 w-px bg-[var(--border)]' />
      <CanvasToolbarButton
        label={fitLabel}
        icon={SelectAll}
        shortcut={fitShortcut}
        onClick={onFit}
      />
    </div>
  )
}
