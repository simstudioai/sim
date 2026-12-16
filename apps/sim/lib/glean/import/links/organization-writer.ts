import { db } from '@sim/db'
import { importWith } from '@/lib/glean/import/kinds'
import { findCreators } from '@/lib/glean/import/links/owners'
import { saveGoLink } from '@/lib/glean/import/links/save'
import type { GleanItemWriter } from '@/lib/glean/import/writer'
import type { GleanGoLinkItem } from '@/lib/glean/types'
import { isSimLinksEnabled } from '@/lib/sim-links/feature-flag'

async function creatorOf(
  executor: Parameters<typeof findCreators>[0],
  organizationId: string,
  { ownerEmail }: GleanGoLinkItem
): Promise<string | null> {
  if (!ownerEmail) return null
  const creators = await findCreators(executor, organizationId, [ownerEmail])
  return creators.get(ownerEmail)?.userId ?? null
}

/**
 * Writes the links everyone in the company can find, for an admin. A new one belongs to the member
 * who made it in Glean, or to the admin where there is none. One brought before keeps its owner,
 * and goes on following Glean whoever that is.
 */
const organizationLinkWriter: GleanItemWriter<'go_link', { creatorId: string | null }> = {
  kind: 'go_link',

  stage: async ({ person, item }) => ({
    creatorId: await creatorOf(db, person.organizationId, item),
  }),

  async write(tx, { person, item, prior, staged }) {
    if (item.unlisted) return { outcome: 'skipped', reason: 'not_owned' }
    const { organizationId, userId } = person
    /** Asked again now that the membership is held: they may have left since. */
    const creatorId = await creatorOf(tx, organizationId, item)
    return saveGoLink(tx, {
      organizationId,
      actorId: userId,
      ownerId: creatorId !== null && creatorId === staged.creatorId ? creatorId : userId,
      onlyWhileTheirs: false,
      item,
      prior,
    })
  },
}

export const organizationLinkKind = importWith(organizationLinkWriter, {
  isAvailable: isSimLinksEnabled,
  alsoHolds: ({ creatorId }) => (creatorId === null ? [] : [creatorId]),
})
