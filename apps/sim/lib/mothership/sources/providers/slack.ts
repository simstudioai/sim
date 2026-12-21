import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { SourceProvider } from '@/lib/mothership/sources/types'

const PAGE_SIZE = 200

/**
 * Slack keeps its places only: the channels each account can see, with what they are called and
 * what they are for. What is said in them is read when someone asks, never kept here.
 */
export const slackSource: SourceProvider = {
  key: 'slack',
  name: 'Slack',
  credentialProviderId: 'slack',
  storage: 'topology',
  /** Listing channels is all it does, public and private. */
  requiredScopes: ['channels:read', 'groups:read'],
  tools: ['slack_list_channels'],
  /**
   * Slack allows each app 20 pages of a listing a minute in a workspace. The crawler takes half,
   * since the organization's workflows share the allowance.
   */
  budgets: [{ scope: 'tenant', name: 'list', requestsPerMinute: 10 }],

  /** Slack is asked for channels only, and a direct message is dropped if one comes back. */
  async list(session, task) {
    const output = await session.call('slack_list_channels', {
      includePrivate: true,
      excludeArchived: true,
      limit: PAGE_SIZE,
      cursor: task.cursor,
    })
    const cursor = toStringOrNull(output.nextCursor)
    return {
      nodes: toArray(output.channels).flatMap((value) => {
        const channel = toRecord(value)
        const id = toStringOrNull(channel.id)
        if (!id || channel.is_im === true || channel.is_mpim === true) return []
        const topic = toStringOrNull(channel.topic)
        const purpose = toStringOrNull(channel.purpose)
        return [
          {
            tenant: session.tenant,
            type: 'channel',
            externalId: id,
            name: `#${toStringOrNull(channel.name) ?? id}`,
            meta: { ...(topic && { topic }), ...(purpose && { purpose }) },
            version: String(channel.updated ?? channel.created ?? 0),
            document: false,
          },
        ]
      }),
      ...(cursor && { tasks: [{ cursor }] }),
    }
  },
}
