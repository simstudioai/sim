import type { ReactNode } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  MenuActionItems,
  RowActionsTrigger,
  Section,
} from '@sim/emcn'
import { EyeOff } from '@sim/emcn/icons'

interface WidgetProps {
  /** The widget's name: its title unless `label` is given, and how its `⋯` names it. */
  name: string
  /** The title line, when it carries more than the name (a provider's mark). */
  label?: ReactNode
  /** Controls on the title line's right before the `⋯`, such as a range menu. */
  action?: ReactNode
  /** Hides this widget from Home, the first item in its header's `⋯`. */
  onHide: () => void
  /** Items after Hide in the header's `⋯`. */
  menuItems?: ReactNode
  onMenuOpenChange?: (open: boolean) => void
  /** A figure under the title at the page header's size, such as a period's total. */
  figure?: string
  /** The one muted line where the content would be, when there is none. */
  empty?: ReactNode
  children?: ReactNode
}

/**
 * A Home widget: a flat section titled like every Home section (28px header, medium body ink) with
 * a `⋯` that offers Hide, an optional figure, then its content at its own height.
 */
export function Widget({
  name,
  label = name,
  action,
  onHide,
  menuItems,
  onMenuOpenChange,
  figure,
  empty,
  children,
}: WidgetProps) {
  return (
    <Section
      label={label}
      actions={
        <div className='flex items-center gap-1'>
          {action}
          <DropdownMenu onOpenChange={onMenuOpenChange}>
            <DropdownMenuTrigger asChild>
              <RowActionsTrigger aria-label={`Actions for ${name}`} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end' width='menu' className='max-h-80 overflow-y-auto'>
              <MenuActionItems
                actions={[{ label: `Hide ${name.toLowerCase()}`, icon: EyeOff, onSelect: onHide }]}
              />
              {menuItems && (
                <>
                  <DropdownMenuSeparator />
                  {menuItems}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      }
      empty={empty}
    >
      {figure !== undefined && (
        <p className='pl-2 text-2xl font-medium tracking-title text-[var(--text-primary)] tabular-nums'>
          {figure}
        </p>
      )}
      {children}
    </Section>
  )
}
