import type { ComponentType, SVGProps } from 'react'
import { Button, cn, Tooltip } from '@sim/emcn'

interface ToolbarButtonProps {
  /** Any SVG icon component, e.g. from `@sim/emcn/icons`. */
  icon: ComponentType<SVGProps<SVGSVGElement>>
  /** Reduces optically dense filled glyphs while keeping the standard button hit target. */
  iconSize?: 'default' | 'compact'
  label: string
  shortcut?: string
  isActive?: boolean
  disabled?: boolean
  /** Why the button is disabled, shown in its tooltip in place of the label. */
  disabledReason?: string
  onClick: () => void
}

/** A single icon button for the editor's floating toolbars (bubble menu, link hover card). */
export function ToolbarButton({
  icon: Icon,
  iconSize = 'default',
  label,
  shortcut,
  isActive,
  disabled,
  disabledReason,
  onClick,
}: ToolbarButtonProps) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <Button
          type='button'
          variant={isActive ? 'active' : 'ghost'}
          size='icon'
          aria-label={label}
          aria-pressed={isActive}
          disabled={disabled}
          disabledReason={disabledReason}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onClick}
          className={cn(
            'focus-visible:bg-[var(--surface-hover)] max-sm:size-10',
            !isActive && 'hover-hover:bg-[var(--surface-hover)]'
          )}
        >
          <Icon className={iconSize === 'compact' ? 'size-3.5' : 'size-4'} />
        </Button>
      </Tooltip.Trigger>
      <Tooltip.Content>
        {disabled && disabledReason ? (
          disabledReason
        ) : shortcut ? (
          <Tooltip.Shortcut keys={shortcut}>{label}</Tooltip.Shortcut>
        ) : (
          label
        )}
      </Tooltip.Content>
    </Tooltip.Root>
  )
}

/** Thin vertical separator between groups of {@link ToolbarButton}s. */
export function ToolbarDivider() {
  return <div className='mx-0.5 h-6 w-px bg-[var(--border)] sm:h-4.5' />
}
