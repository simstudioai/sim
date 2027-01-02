import { cn } from '@sim/emcn'

/** Draft typography shared by every composer and the Search field. */
export const PROMPT_TEXT_CLASSES = 'text-sm leading-body max-md:pointer-coarse:text-md'

/**
 * Box and typography shared by the textarea and its mirror overlay — both must
 * produce identical line wrapping so the overlay text sits exactly over the
 * (transparent) textarea text.
 */
const PROMPT_FIELD_CLASSES = cn(
  'm-0 box-border min-h-5.5 w-full border-0 bg-transparent [overflow-wrap:anywhere]',
  'px-0 py-1',
  PROMPT_TEXT_CLASSES
)

/**
 * The textarea grows to its full content height (`h-auto`, no internal scroll);
 * the shared scroller clips and scrolls it. `PromptEditor` makes the text
 * transparent when its mention overlay paints the visible content. The composer's
 * frame is the field's box, so forced colors draws no second outline inside it.
 */
export const TEXTAREA_BASE_CLASSES = cn(
  PROMPT_FIELD_CLASSES,
  'block h-auto resize-none overflow-hidden',
  'text-[var(--text-primary)] caret-[var(--text-primary)] outline-hidden forced-colors:outline-none',
  'placeholder:text-[var(--text-muted)]',
  'focus-visible:ring-0 focus-visible:ring-offset-0'
)

/**
 * Pinned over the full-height textarea (`inset-0` of the sizer). Both are flow
 * children of the same scroller, so they scroll together natively — no JS
 * scroll-sync, so the caret and mirrored text never drift apart.
 */
export const OVERLAY_CLASSES = cn(
  PROMPT_FIELD_CLASSES,
  'pointer-events-none absolute inset-0 whitespace-pre-wrap',
  'text-[var(--text-primary)]'
)

/** Single scroll container for the textarea + overlay; caps height and hides its scrollbar. */
export const SCROLLER_CLASSES = cn(
  'relative overflow-x-hidden overflow-y-auto max-md:overscroll-y-contain',
  '[scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden'
)

/**
 * The editor's box inside a composer frame: 4px of inline inset so the text clears the frame's
 * curve, the gap above the toolbar (room for its controls' hit areas on a touch phone), and the height cap (a quarter of the viewport on a phone).
 */
export const COMPOSER_EDITOR_CLASSES =
  'mb-3 max-h-50 px-1 max-md:mb-1 max-md:pointer-coarse:mb-2.5 max-md:max-h-[min(200px,calc(var(--mobile-viewport-height,100dvh)*0.25))]'
