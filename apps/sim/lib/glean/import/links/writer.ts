import { saveGoLink } from '@/lib/glean/import/links/save'
import type { GleanItemWriter } from '@/lib/glean/import/writer'

/**
 * Writes the unlisted go links a person made. Listed ones belong to the organization, whose own
 * import brings them, so one that became listed since is refused.
 */
export const goLinkWriter: GleanItemWriter<'go_link'> = {
  kind: 'go_link',

  async write(tx, { person, item, prior }) {
    if (!item.unlisted || !item.ownedByCaller) return { outcome: 'skipped', reason: 'not_owned' }
    const { organizationId, userId } = person
    return saveGoLink(tx, {
      organizationId,
      actorId: userId,
      ownerId: userId,
      onlyWhileTheirs: true,
      item,
      prior,
    })
  },
}
