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
                className='w-[76px] max-sm:h-10'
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
                <MoreHorizontal className='size-[16px]' />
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
        {items.map(({ label: itemLabel, icon: Icon, shortcut, active, disabled, onSelect }) => (
          <DropdownMenuItem
            key={itemLabel}
            role='menuitemcheckbox'
            aria-checked={active}
            active={active}
            disabled={disabled}
            onSelect={() => {
              if (!editor.isDestroyed && editor.isEditable) onSelect()
            }}
          >
            <Icon className='size-[16px]' />
            <DropdownMenuItemLabel label={itemLabel} />
            {shortcut && <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut>}
            {active && <Check className='size-[16px]' />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
