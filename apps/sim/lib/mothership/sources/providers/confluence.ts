import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import {
  atlassianBudgets,
  reachesSite,
  readSite,
  siteCalls,
  siteListings,
} from '@/lib/mothership/sources/providers/atlassian'
import { versionOf } from '@/lib/mothership/sources/providers/version'
import type { SourceNode, SourceProvider } from '@/lib/mothership/sources/types'

const PAGE_SIZE = 250
const spaceRef = (externalId: string) => ({ type: 'space', externalId })

function pageNode(tenant: string, id: unknown, value: Record<string, unknown>): SourceNode | null {
  const externalId = toStringOrNull(id)
  const spaceId = toStringOrNull(value.spaceId)
  const version = toRecord(value.version).number
  if (!externalId || !spaceId || version == null) return null
  return {
    tenant,
    type: 'page',
    externalId,
    parent: spaceRef(spaceId),
    name: toStringOrNull(value.title) ?? externalId,
    version: String(version),
    document: true,
  }
}

/** Confluence links a page from its site's wiki, so a link without a host is made whole. */
function pageUrl(tenant: string, link: string | null): string | undefined {
  if (!link) return undefined
  if (URL.canParse(link)) return link
  const path = link.startsWith('/') ? link : `/${link}`
  return new URL(path.startsWith('/wiki/') ? path : `/wiki${path}`, `https://${tenant}`).toString()
}

/**
 * Confluence lists only the pages an account can open, restrictions included, so each account's
 * listing is the access of every page in it.
 */
export const confluenceSource: SourceProvider = {
  key: 'confluence',
  name: 'Confluence',
  credentialProviderId: 'confluence',
  storage: 'content',
  tools: ['confluence_list_spaces', 'confluence_list_pages_in_space', 'confluence_retrieve'],
  budgets: atlassianBudgets('confluence'),
  ownsTenant: reachesSite('Confluence'),
  documents: ['page'],
  rereadMs: 28 * 24 * 60 * 60_000,

  async list(session, task) {
    if (!task.tenant) return siteListings(session, 'Confluence')
    const { tenant, cursor, parent } = task
    const call = await siteCalls(session, 'Confluence', tenant)
    if (parent) {
      const output = await call('confluence_list_pages_in_space', {
        spaceId: parent,
        status: 'current',
        limit: PAGE_SIZE,
        cursor,
      })
      const next = toStringOrNull(output.nextCursor)
      return {
        nodes: toArray(output.pages).flatMap((value) => {
          const page = toRecord(value)
          return pageNode(tenant, page.id, page) ?? []
        }),
        ...(next && { tasks: [{ ...task, cursor: next }] }),
      }
    }
    const output = await call('confluence_list_spaces', {
      limit: PAGE_SIZE,
      cursor,
    })
    const next = toStringOrNull(output.nextCursor)
    const nodes = toArray(output.spaces).flatMap((value): SourceNode[] => {
      const space = toRecord(value)
      const id = toStringOrNull(space.id)
      const name = toStringOrNull(space.name)
      if (!id || !name) return []
      const key = toStringOrNull(space.key)
      const description = toStringOrNull(toRecord(space.description).value)
      return [
        {
          tenant,
          ...spaceRef(id),
          name,
          meta: { ...(key && { key }), ...(description && { description }) },
          version: versionOf(key, name, description),
          document: false,
        },
      ]
    })
    return {
      nodes,
      tasks: [
        ...nodes.map(({ externalId }) => ({ tenant, parent: externalId })),
        ...(next ? [{ ...task, cursor: next }] : []),
      ],
    }
  },

  async read(session, { tenant, externalId }) {
    const page = await (
      await siteCalls(session, 'Confluence', tenant)
    )('confluence_retrieve', {
      pageId: externalId,
    })
    const node = pageNode(tenant, page.pageId, page)
    const content = toStringOrNull(page.content)
    if (!node || !content || page.status !== 'current') return null
    const changedAt = toStringOrNull(toRecord(page.version).createdAt)
    return {
      node,
      content,
      url: pageUrl(tenant, toStringOrNull(page.url)),
      activeAt: new Date(changedAt ?? 0),
    }
  },

  reads: {
    confluence_retrieve: (params, output) => {
      const host = readSite(params)
      return host ? pageNode(host, output.pageId, output) : null
    },
  },
}
