/**
 * The sandbox open in the editor. Only the id lives in the URL; the object is
 * derived from the already-loaded list, so a stale id from an old link simply
 * falls back to the list rather than rendering a broken detail view.
 */
export const sandboxIdParam = {
  key: 'sandboxId',
} as const

/** The new-sandbox form. */
export const sandboxCreateParam = { key: 'create-sandbox' } as const
