import type { ServerSelectorKey } from '@/lib/selectors/manifest'
import { resolveSelectorOAuthAccessToken } from '@/lib/selectors/server/credentials'
import {
  SelectorContextUnavailableError,
  SelectorOptionsUnavailableError,
} from '@/lib/selectors/server/errors'
import { flatSelectorResult } from '@/lib/selectors/server/providers/flat-results'
import { fetchProviderJson } from '@/lib/selectors/server/providers/http'
import {
  detailSelectorResult,
  type ExecuteServerSelectorArgs,
  type ServerSelectorAttachmentMap,
} from '@/lib/selectors/server/types'
import type { SafeSelectorOption } from '@/lib/selectors/types'
import {
  asDatabaseSearchResult,
  notionDatabaseUrl,
  notionDataSourceHeaders,
} from '@/tools/notion/data-source'
import { extractTitleFromItem } from '@/tools/notion/utils'

type NotionSelectorKey = Extract<ServerSelectorKey, 'notion.databases' | 'notion.pages'>

const credential = {
  kind: 'stored',
  field: 'oauthCredential',
  serviceIds: ['notion'],
} as const

const PAGE_SIZE = 100
const MAX_PAGES = 20

interface NotionSearchPage {
  results?: unknown[]
  has_more?: boolean
  next_cursor?: string | null
}

async function notionToken(args: ExecuteServerSelectorArgs): Promise<string> {
  if (!args.credential) throw new SelectorOptionsUnavailableError()
  return resolveSelectorOAuthAccessToken({
    credential: args.credential,
    serviceId: 'notion',
    protectedValues: args.protectedValues,
  })
}

function toNotionOption(value: unknown, requestedId?: string): SafeSelectorOption | null {
  if (!value || typeof value !== 'object' || typeof (value as { id?: unknown }).id !== 'string') {
    return null
  }
  return {
    id: requestedId ?? (value as { id: string }).id,
    label: extractTitleFromItem(value),
  }
}

async function getNotionObject(
  args: ExecuteServerSelectorArgs,
  object: 'database' | 'page',
  id: string
): Promise<SafeSelectorOption> {
  const token = await notionToken(args)
  const value = await fetchProviderJson<unknown>(
    object === 'database'
      ? notionDatabaseUrl(id)
      : `https://api.notion.com/v1/pages/${encodeURIComponent(id)}`,
    {
      headers: notionDataSourceHeaders({ accessToken: token }),
      signal: args.signal,
      redirect: 'error',
    }
  )
  const option = toNotionOption(value, id)
  if (!option) throw new SelectorOptionsUnavailableError()
  return option
}

async function listNotionObjects(
  args: ExecuteServerSelectorArgs,
  object: 'database' | 'page'
): Promise<{ items: SafeSelectorOption[]; truncated: boolean }> {
  const token = await notionToken(args)
  const results: unknown[] = []
  let cursor: string | undefined
  let truncated = false

  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await fetchProviderJson<NotionSearchPage>('https://api.notion.com/v1/search', {
      method: 'POST',
      headers: notionDataSourceHeaders({ accessToken: token }),
      body: JSON.stringify({
        filter: { value: object === 'database' ? 'data_source' : 'page', property: 'object' },
        page_size: PAGE_SIZE,
        ...(cursor ? { start_cursor: cursor } : {}),
      }),
      signal: args.signal,
      redirect: 'error',
    })
    if (Array.isArray(data.results)) results.push(...data.results)
    if (!data.has_more) break
    const nextCursor = data.next_cursor?.trim()
    if (!nextCursor) {
      truncated = true
      break
    }
    cursor = nextCursor
    if (page === MAX_PAGES - 1) truncated = true
  }

  const seen = new Set<string>()
  return {
    items: results.flatMap((value) => {
      const option = toNotionOption(asDatabaseSearchResult(value))
      if (!option || seen.has(option.id)) return []
      seen.add(option.id)
      return [option]
    }),
    truncated,
  }
}

async function executeNotionObjects(args: ExecuteServerSelectorArgs, object: 'database' | 'page') {
  if (args.request.kind === 'detail') {
    const id = args.request.id.trim()
    if (!/^[0-9a-f-]{32,36}$/i.test(id)) throw new SelectorContextUnavailableError()
    return detailSelectorResult(await getNotionObject(args, object, id))
  }
  const { items, truncated } = await listNotionObjects(args, object)
  return flatSelectorResult(
    args.request,
    items,
    true,
    truncated ? { truncated: { reason: 'provider-cap', pages: MAX_PAGES } } : undefined
  )
}

export const notionSelectorAttachments = {
  'notion.databases': {
    credential,
    destination: 'fixed',
    execute: async (args) => executeNotionObjects(args, 'database'),
  },
  'notion.pages': {
    credential,
    destination: 'fixed',
    execute: async (args) => executeNotionObjects(args, 'page'),
  },
} satisfies ServerSelectorAttachmentMap<NotionSelectorKey>
