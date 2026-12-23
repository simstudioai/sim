/**
 * The centred 768px reading column, for catalog pages that read as a list rather than a
 * table (workspace Integrations and Skills, organization Connections). Tables and logs stay full
 * width.
 */
export const READING_COLUMN_CLASS = 'mx-auto w-full max-w-reading'

/**
 * The header's frame on a reading-column page: the column plus the base 3rem page gutter each side,
 * so the title and tabs, which carry the gutter as padding, land on the column's edge. The gutter is
 * written out, not read from `--spacing-page-inline`: a resource page grows that on a very wide
 * window, which would widen this frame past the column.
 */
export const READING_FRAME_CLASS = 'mx-auto w-full max-w-[calc(var(--container-reading)+6rem)]'

/**
 * Holds `Resource.Options inset={false}` inside a reading column: sticky at the top of the
 * scroll body, so the search sits on the column's edges and the column's gap sets the rhythm.
 */
export const READING_OPTIONS_CLASS = 'sticky top-0 z-10 bg-[var(--bg)]'

/**
 * The scroll body of a reading-column page: the page gutter, with the scrollbar's lane reserved on
 * both edges so the centred column lands where the header's does (a one-sided lane shifts it left
 * by half the scrollbar).
 */
export const READING_SCROLL_BODY_CLASS =
  'min-h-0 flex-1 overflow-y-auto px-4 pb-[env(safe-area-inset-bottom)] md:[scrollbar-gutter:stable_both-edges] md:px-page-inline'
