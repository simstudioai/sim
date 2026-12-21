import { z } from 'zod'
import { GleanUnreadableError } from '@/lib/glean/errors'
import type { GleanRest } from '@/lib/glean/rest'

export const SHORTCUTS_PAGE_SIZE = 100
/** Far past any company's links; only a listing that never ends reaches it. */
const MAX_PAGES = 1_000

const pageSchema = z.object({
  shortcuts: z.array(z.unknown()).nullish(),
  meta: z.object({
    cursor: z.string().nullish(),
    hasNextPage: z.boolean().nullish(),
    /** How many links there are on all pages together. */
    totalItemCount: z.number().nullish(),
  }),
})

/**
 * The go links Glean gives a person, a page at a time.
 *
 * @throws {GleanUnreadableError} If the pages lead nowhere, so that a loop that ends saw the last one.
 */
export async function* shortcutPages(
  rest: GleanRest
): AsyncGenerator<{ shortcuts: unknown[]; total?: number }> {
  const cursors = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const { shortcuts, meta } = await rest.post(
      'listshortcuts',
      { pageSize: SHORTCUTS_PAGE_SIZE, cursor },
      pageSchema
    )
    yield { shortcuts: shortcuts ?? [], total: meta.totalItemCount ?? undefined }
    if (!meta.hasNextPage) return
    if (!meta.cursor || cursors.has(meta.cursor)) {
      throw new GleanUnreadableError('unexpected_shape', 'listshortcuts: meta.cursor')
    }
    cursor = meta.cursor
    cursors.add(cursor)
  }
  throw new GleanUnreadableError('unexpected_shape', 'listshortcuts: more pages than expected')
}
