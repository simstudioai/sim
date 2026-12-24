import { toNumberOrNull } from '@sim/utils/coerce'
import { getErrorMessage } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import {
  AtlassianSiteNotAccessibleError,
  AtlassianSiteNotMatchedError,
  listAtlassianSiteHosts,
  normalizeAtlassianSiteUrl,
  resolveAtlassianCloudId,
} from '@/lib/atlassian/discovery'
import { getRetryAfterMs } from '@/lib/knowledge/documents/utils'
import { refused } from '@/lib/mothership/sources/session'
import {
  type SourceBudget,
  SourceCallError,
  type SourceListing,
  type SourceSession,
} from '@/lib/mothership/sources/types'

type Product = 'Jira' | 'Confluence'

/**
 * Atlassian counts calls against one hourly pool of 65,000 points for every customer of an app, at
 * a point or two a call, so the crawler keeps to a share of it as well as to one for each site. The
 * site's comes first, so that a busy site waits without holding a share of everyone's. A refusal
 * holds back everyone's only when Atlassian names that pool in its `RateLimit-Reason`
 * (`jira-quota-global-based`, `conf-global-based`), not a site's quota or a burst.
 */
export function atlassianBudgets(name: string): readonly SourceBudget[] {
  return [
    { scope: 'tenant', name, requestsPerMinute: 60 },
    { scope: 'app', name: 'atlassian', requestsPerMinute: 200, overLimit: /global/i },
  ]
}

/**
 * Whether an account itself reaches a site, by its exact host. A read tool can name a site the
 * account does not reach, and be answered from one it does.
 */
export function reachesSite(product: Product) {
  return async (session: SourceSession, host: string): Promise<boolean> => {
    try {
      await siteCalls(session, product, host)
      return true
    } catch (error) {
      if (error instanceof SourceCallError && error.kind === 'gone') return false
      throw error
    }
  }
}

/** Says what a failed look-up of the account's sites means, as a call through a tool would. */
async function lookUp<T>(sites: Promise<T>): Promise<T> {
  try {
    return await sites
  } catch (error) {
    if (
      error instanceof AtlassianSiteNotAccessibleError ||
      error instanceof AtlassianSiteNotMatchedError
    )
      throw new SourceCallError('gone', error.message)
    throw refused({
      status: toNumberOrNull(toRecord(error).status) ?? undefined,
      message: getErrorMessage(error),
      retryAfterMs: getRetryAfterMs(error),
    })
  }
}

/** An account can reach several sites, and each is a tenant of its own, named by its host. */
export async function siteListings(
  session: SourceSession,
  product: Product
): Promise<SourceListing> {
  const hosts = await lookUp(listAtlassianSiteHosts(session.accessToken, product))
  return { nodes: [], tasks: hosts.map((tenant) => ({ tenant })) }
}

/**
 * The site a read tool call named, in the form {@link siteListings} gives, where it can be told what
 * site answered: a call that names its site by id is answered from that site, whatever host it names.
 */
export function readSite({ domain, cloudId }: Record<string, unknown>): string | null {
  if (cloudId) return null
  if (typeof domain !== 'string') return null
  const url = normalizeAtlassianSiteUrl(domain)
  return URL.canParse(url) ? new URL(url).hostname : null
}

/** Calls tools on one site, at that site's expense. */
export async function siteCalls(
  session: SourceSession,
  product: Product,
  host: string
): Promise<SourceSession['call']> {
  const known = sitesOf.get(session) ?? new Map<string, string>()
  sitesOf.set(session, known)
  const key = `${product}:${host}`
  const cloudId =
    known.get(key) ??
    (await lookUp(
      resolveAtlassianCloudId({
        domain: host,
        accessToken: session.accessToken,
        product,
        requireExactMatch: true,
      })
    ))
  known.set(key, cloudId)
  return (toolId, params) => session.call(toolId, { ...params, domain: host, cloudId }, host)
}

/**
 * The site ids a session found, by product and host. The account's sites stay as they are for as
 * long as one session, so it asks Atlassian once each, whatever else the shared cache holds.
 */
const sitesOf = new WeakMap<SourceSession, Map<string, string>>()
