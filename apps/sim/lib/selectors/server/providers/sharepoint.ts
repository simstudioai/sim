import {
  validateMicrosoftGraphId,
  validateSharePointSiteId,
} from '@/lib/core/security/input-validation'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type { ServerSelectorKey } from '@/lib/selectors/manifest'
import { resolveSelectorOAuthAccessToken } from '@/lib/selectors/server/credentials'
import {
  SelectorConnectionUnavailableError,
  SelectorContextUnavailableError,
  SelectorOptionsUnavailableError,
} from '@/lib/selectors/server/errors'
import { fetchProviderJson } from '@/lib/selectors/server/providers/http'
import { graphPageUrl } from '@/lib/selectors/server/providers/microsoft'
import {
  detailSelectorResult,
  type ExecuteServerSelectorArgs,
  listSelectorResult,
  requireListRequest,
  type ServerSelectorAttachmentMap,
} from '@/lib/selectors/server/types'
import type { SafeSelectorOption } from '@/lib/selectors/types'
import { getGraphNextPageUrl } from '@/tools/sharepoint/utils'

type SharePointSelectorKey = Extract<
  ServerSelectorKey,
  'sharepoint.drives' | 'sharepoint.lists' | 'sharepoint.sites'
>

const sharepointCredential = {
  kind: 'stored',
  field: 'oauthCredential',
  serviceIds: ['sharepoint'],
} as const

const siteCredential = {
  kind: 'stored',
  field: 'oauthCredential',
  serviceIds: ['sharepoint', 'microsoft-excel'],
  resourceServiceId: 'sharepoint',
} as const

async function graphToken(args: ExecuteServerSelectorArgs): Promise<string> {
  if (!args.credential) throw new SelectorConnectionUnavailableError()
  return resolveSelectorOAuthAccessToken({
    credential: args.credential,
    serviceId: 'sharepoint',
    protectedValues: args.protectedValues,
  })
}

interface GraphPage<T> {
  items: T[]
  nextCursor?: string
}

async function fetchGraphPage<T>(
  args: ExecuteServerSelectorArgs,
  initialUrl: string
): Promise<GraphPage<T>> {
  const request = requireListRequest(args.selectorKey, args.request)
  const requestUrl = graphPageUrl(request.cursor, initialUrl)
  const token = await graphToken(args)
  const data = await fetchProviderJson<{ value?: T[] } & Record<string, unknown>>(requestUrl, {
    headers: { Authorization: `Bearer ${token}` },
    signal: args.signal,
    redirect: 'error',
  })
  const nextLink = getGraphNextPageUrl(data)
  const nextCursor = nextLink ? graphPageUrl(nextLink, initialUrl) : undefined
  return {
    items: Array.isArray(data.value) ? data.value : [],
    ...(nextCursor ? { nextCursor } : {}),
  }
}

function requireSiteId(value: string | undefined): string {
  const validation = validateSharePointSiteId(value)
  if (!validation.isValid || !validation.sanitized) {
    throw new SelectorContextUnavailableError()
  }
  return validation.sanitized
}

function requireGraphResourceId(value: string): string {
  const trimmed = value.trim()
  const validation = validateMicrosoftGraphId(trimmed, 'id')
  if (!validation.isValid || trimmed.length > 512) {
    throw new SelectorContextUnavailableError()
  }
  return trimmed
}

async function getGraphDetail<T>(args: ExecuteServerSelectorArgs, url: string): Promise<T> {
  const token = await graphToken(args)
  return fetchProviderJson<T>(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: args.signal,
    redirect: 'error',
  })
}

/** Reads one site resource for a selector detail, labeled by its first non-empty name field. */
async function getSiteResourceOption(
  args: ExecuteServerSelectorArgs,
  collection: 'drives' | 'lists',
  resourceId: string,
  nameField: 'name' | 'displayName'
): Promise<SafeSelectorOption> {
  const siteId = requireSiteId(args.context.siteId)
  const requestedId = requireGraphResourceId(resourceId)
  const resource = await getGraphDetail<Record<string, unknown>>(
    args,
    microsoftGraphUrl(
      `/v1.0/sites/${encodeURIComponent(siteId)}/${collection}/${encodeURIComponent(requestedId)}?$select=id,${nameField}`
    )
  )
  const providerId = typeof resource.id === 'string' ? resource.id.trim() : ''
  const name = resource[nameField]
  const label = (typeof name === 'string' ? name.trim() : '') || providerId
  if (!providerId || !label) throw new SelectorOptionsUnavailableError()
  return { id: requestedId, label }
}

async function listDrives(args: ExecuteServerSelectorArgs) {
  const siteId = requireSiteId(args.context.siteId)
  const page = await fetchGraphPage<{ id: string; name: string }>(
    args,
    microsoftGraphUrl(`/v1.0/sites/${encodeURIComponent(siteId)}/drives?$select=id,name&$top=999`)
  )
  return {
    items: page.items.map((drive) => ({ id: drive.id, label: drive.name || drive.id })),
    nextCursor: page.nextCursor,
  }
}

async function getSite(
  args: ExecuteServerSelectorArgs,
  siteId: string
): Promise<SafeSelectorOption> {
  const requestedId = requireSiteId(siteId)
  const site = await getGraphDetail<{
    id?: string
    name?: string | null
    displayName?: string | null
  }>(
    args,
    microsoftGraphUrl(
      `/v1.0/sites/${encodeURIComponent(requestedId)}?$select=id,name,displayName,webUrl`
    )
  )
  const providerId = typeof site.id === 'string' ? site.id.trim() : ''
  const displayName = typeof site.displayName === 'string' ? site.displayName.trim() : ''
  const name = typeof site.name === 'string' ? site.name.trim() : ''
  const label = displayName || name || providerId
  if (!providerId || !label) throw new SelectorOptionsUnavailableError()
  return { id: requestedId, label }
}

async function listLists(args: ExecuteServerSelectorArgs) {
  const siteId = requireSiteId(args.context.siteId)
  const page = await fetchGraphPage<{
    id: string
    displayName: string
    list?: { hidden?: boolean }
  }>(
    args,
    microsoftGraphUrl(
      `/v1.0/sites/${encodeURIComponent(siteId)}/lists?$select=id,displayName,description,webUrl,list&$top=999`
    )
  )
  return {
    items: page.items
      .filter((list) => list.list?.hidden !== true)
      .map((list) => ({ id: list.id, label: list.displayName })),
    nextCursor: page.nextCursor,
  }
}

async function listSites(args: ExecuteServerSelectorArgs) {
  const request = requireListRequest(args.selectorKey, args.request)
  const url = new URL(microsoftGraphUrl('/v1.0/sites'))
  url.searchParams.set('search', request.search?.trim() || '*')
  url.searchParams.set('$select', 'id,name,displayName,webUrl,createdDateTime,lastModifiedDateTime')
  url.searchParams.set('$top', '999')
  const page = await fetchGraphPage<{ id: string; name: string; displayName?: string }>(
    args,
    url.toString()
  )
  return {
    items: page.items.map((site) => ({ id: site.id, label: site.displayName || site.name })),
    nextCursor: page.nextCursor,
  }
}

export const sharepointSelectorAttachments = {
  'sharepoint.drives': {
    credential: sharepointCredential,
    destination: 'fixed',
    execute: async (args) => {
      if (args.request.kind === 'detail') {
        return detailSelectorResult(
          await getSiteResourceOption(args, 'drives', args.request.id, 'name')
        )
      }
      const page = await listDrives(args)
      return listSelectorResult(page.items, page.nextCursor)
    },
  },
  'sharepoint.lists': {
    credential: sharepointCredential,
    destination: 'fixed',
    execute: async (args) => {
      if (args.request.kind === 'detail') {
        return detailSelectorResult(
          await getSiteResourceOption(args, 'lists', args.request.id, 'displayName')
        )
      }
      const page = await listLists(args)
      return listSelectorResult(page.items, page.nextCursor)
    },
  },
  'sharepoint.sites': {
    credential: siteCredential,
    destination: 'fixed',
    execute: async (args) => {
      if (args.request.kind === 'detail') {
        return detailSelectorResult(await getSite(args, args.request.id))
      }
      const page = await listSites(args)
      return listSelectorResult(page.items, page.nextCursor)
    },
  },
} satisfies ServerSelectorAttachmentMap<SharePointSelectorKey>
