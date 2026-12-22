import { cn, MENU_STYLES } from '@sim/emcn'

/**
 * Shared chrome for the editor's keyboard-driven suggestion popups — the `/` slash-command menu and
 * the `@` mention menu — composed from the platform menu styles so they read like every other menu.
 */

/** The floating panel: the menu surface with the enter animation, width-capped like the chat mention menu. */
export const SUGGESTION_SURFACE_CLASS = cn(
  MENU_STYLES.surface,
  MENU_STYLES.padding,
  'max-w-80 min-w-[220px] origin-top-left animate-in duration-100 fade-in-0 zoom-in-95 slide-in-from-top-2 motion-reduce:animate-none'
)

/**
 * A scrollable list body, added alongside {@link SUGGESTION_SURFACE_CLASS}. Caps the height and scrolls
 * so a long workspace list never overflows its container.
 */
export const SUGGESTION_SCROLL_CLASS = 'max-h-80 scroll-py-1 overflow-y-auto overscroll-none'

/** A selectable row: the menu row with a 16px icon in `--text-icon` and a truncating label. The `img`
 * rules size custom-block image icons (rendered as `<img>`, so the `svg` rules never reach them). */
export const SUGGESTION_ITEM_CLASS = cn(
  MENU_STYLES.rowLayout,
  MENU_STYLES.sizes.md.className,
  'relative w-full cursor-pointer text-left text-[var(--text-body)] outline-hidden transition-colors select-none [&_img]:pointer-events-none [&_img]:size-[16px] [&_img]:shrink-0 [&_svg]:pointer-events-none [&_svg]:size-[16px] [&_svg]:shrink-0 [&_svg]:text-[var(--text-icon)] [&>span]:min-w-0 [&>span]:truncate'
)

/** A group heading above a run of rows. */
export const SUGGESTION_GROUP_LABEL_CLASS = MENU_STYLES.heading
