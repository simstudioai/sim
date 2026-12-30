import type { ComponentType, SVGProps } from 'react'
import {
  Button,
  Chip,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemLabel,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  Tooltip,
} from '@sim/emcn'
import { Check, ChevronDown, MoreHorizontal } from '@sim/emcn/icons'
import type { Editor } from '@tiptap/react'

interface ToolbarMenuProps {
  editor: Editor
  label: string
  value?: string
  active?: boolean
  items: {
    label: string
    icon: ComponentType<SVGProps<SVGSVGElement>>
    shortcut?: string
    active: boolean
    disabled?: boolean
    /** Why the item is disabled: a tooltip, and part of the row's accessible name. */
    disabledReason?: string
    onSelect: () => void
  }[]
}

/**
 * Formatting commands share the platform menu while retaining the editor's selection.
 * Focusing the trigger before its portal opens keeps TipTap's blur handler inside the toolbar.
 */
export function ToolbarMenu({ editor, label, value, active, items }: ToolbarMenuProps) {
  if (!editor.isEditable) return null

  return (
    <DropdownMenu modal={false}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <DropdownMenuTrigger asChild>
            {value ? (
              <Chip
                rightIcon={ChevronDown}
                aria-label={label}
                className='w-19 max-sm:h-10'
                onPointerDown={(event) => event.currentTarget.focus()}
              >
                {value}
              </Chip>
            ) : (
              <Button
                type='button'
                variant={active ? 'active' : 'ghost'}
                size='icon'
                aria-label={label}
                className={cn(
                  'focus-visible:bg-[var(--surface-hover)] max-sm:size-10',
                  !active && 'hover-hover:bg-[var(--surface-hover)]'
                )}
                onPointerDown={(event) => event.currentTarget.focus()}
              >
                <MoreHorizontal className='size-4' />
              </Button>
            )}
          </DropdownMenuTrigger>
        </Tooltip.Trigger>
        <Tooltip.Content>{label}</Tooltip.Content>
      </Tooltip.Root>
      <DropdownMenuContent
        align='start'
        width='menu'
        onCloseAutoFocus={(event) => {
          if (editor.isFocused) event.preventDefault()
        }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {items.map(
          ({
            label: itemLabel,
            icon: Icon,
            shortcut,
            active,
            disabled,
            disabledReason,
            onSelect,
          }) => {
            const reason = disabled ? disabledReason : undefined
            const item = (
              <DropdownMenuItem
                key={itemLabel}
                role='menuitemcheckbox'
                aria-checked={active}
                aria-label={reason ? `${itemLabel} — ${reason}` : undefined}
                active={active}
                disabled={disabled}
                onSelect={() => {
                  if (!editor.isDestroyed && editor.isEditable) onSelect()
                }}
              >
                <Icon className='size-4' />
                <DropdownMenuItemLabel label={itemLabel} />
                {shortcut && <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut>}
                {active && <Check className='size-4' />}
              </DropdownMenuItem>
            )
            if (!reason) return item
            return (
              <Tooltip.Root key={itemLabel}>
                <Tooltip.Trigger asChild>
                  <span className='block'>{item}</span>
                </Tooltip.Trigger>
                <Tooltip.Content>{reason}</Tooltip.Content>
              </Tooltip.Root>
            )
          }
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
