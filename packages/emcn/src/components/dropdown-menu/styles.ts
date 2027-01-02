import { chipContentGap, chipFieldSurfaceClass, chipFieldTextClass } from '#chip-chrome'
import { cn } from '#cn'

/**
 * Shared chrome for action menus, picker lists, and their floating surfaces: a
 * 10px popup with the control edge and 4px inset; 30px rows of 13px control type
 * on an item's 6px radius, 8px between icon and label; 28px group headings.
 */
export const MENU_STYLES = {
  surface:
    'rounded-xl border border-[var(--border-control)] bg-[var(--surface-popup)] text-[var(--text-body)] shadow-medium',
  padding: 'p-1',
  /** The platform's one menu width (15rem) for action and options menus. */
  width: 'w-60',
  rowLayout: 'flex min-w-0 items-center gap-2 rounded-md px-2 max-md:pointer-coarse:min-h-11',
  sizes: {
    sm: { height: 24, className: 'h-6 text-caption' },
    md: { height: 30, className: 'h-7.5 text-control' },
  },
  heading: 'flex h-7 items-center px-2 font-medium text-[var(--text-muted)] text-caption',
  /** The one unworded spinner row a menu or picker shows until its rows arrive. */
  loading: 'flex h-7.5 items-center justify-center',
  /** Why a menu's or picker's rows did not arrive, set like a heading in error ink. */
  error: 'flex min-h-7 items-center px-2 py-1 text-[var(--text-error)] text-caption',
  /** The one muted line a list shows when nothing matches. */
  empty: 'flex h-7.5 items-center px-2 text-[var(--text-muted)] text-caption',
  selectionIcon: 'ml-auto size-4 shrink-0 text-[var(--text-icon)]',
  separator: 'mx-2 my-1 border-[var(--border)] border-t',
  search: `${chipFieldSurfaceClass} my-0.5 flex h-7.5 shrink-0 items-center ${chipContentGap} px-2 max-md:pointer-coarse:min-h-11`,
  searchInput: cn(chipFieldTextClass, 'size-full min-w-0 bg-transparent text-sm'),
} as const
