import { createHash } from 'node:crypto'
import { mapSettledWithConcurrency } from '@sim/utils/concurrency'
import {
  pageKey,
  scopedPage,
  type WebsitePage,
  type WebsiteScope,
} from '@/connectors/website/sitemap'

/** Pages read at once while crawling, bounding the load a sync puts on one site. */
const CRAWL_CONCURRENCY = 4

/**
 * What reading one page told the crawl: the page as it belongs in the listing, if it does, and the
 * links it offers. A listed page is identified by the URL it was finally served at, which may
 * differ from the URL the crawl requested.
 */
export interface CrawledPage<T> {
  value: T
  /** The page as it belongs in the listing, absent when it does not. */
  listedAs?: WebsitePage
  /**
   * The page exists but is withdrawn (it opts out, or is permanently unreadable): `value` still
   * reaches the sync, so a copy indexed before is replaced even when the crawl is incomplete.
   */
  withdrawn?: boolean
  /**
   * Another page the page names as canonical: it is read and listed in this page's place, under
   * its own URL and text, so its listing and its later reads agree. The page is listed itself
   * only when that cannot happen: the cap is full, or the canonical page named it back.
   */
  canonical?: WebsitePage
  links: string[]
  /** Where the page's relative links resolve: its final URL after redirects, or its `<base>`. */
  base?: string
}

/**
 * Where a crawl stands between slices, small enough to carry in a listing cursor: the pages left
 * at the current depth, those found for the next, a short hash of every page queued or listed, how
 * many pages it has admitted against `maxPages` and listed, and whether the cap turned any away.
 */
export interface CrawlFrontier {
  depth: number
  level: string[]
  next: string[]
  seen: string[]
  /**
   * Each page that handed its place to a canonical page, to that page: a chain of canonicals
   * resolves to its last page, and a cycle lists one of its pages.
   */
  handedOff: Record<string, string>
  /** Pages already listed, so a later read under another URL of one of them is not listed again. */
  listedIds: string[]
  admitted: number
  listed: number
  capped: boolean
}

interface CrawlLimits {
  maxPages: number
  maxDepth: number
  /** Cancels reads in flight; what was found by then is still returned. */
  signal?: AbortSignal
  /** No read starts after this time; reads in flight finish and the slice ends with a frontier. */
  endsAt?: number
  /** Ends the slice once this many pages are listed. */
  maxListed?: number
  /** Ends the slice once this many pages are listed or withdrawn, bounding what it returns. */
  maxDocuments?: number
}

/** One slice of a crawl: what it listed, and the frontier to resume from unless it finished. */
export interface CrawlSlice<T> {
  listed: { page: WebsitePage; value: T }[]
  /** Pages this slice read and withdrew, whose values replace any copy indexed before. */
  withdrawn: T[]
  /** Pages the whole crawl has listed, this slice and those before it. */
  listedTotal: number
  /** The page cap turned pages away, in this slice or one before it. */
  truncated: boolean
  incomplete: boolean
  frontier?: CrawlFrontier
}

/** A page's identity, hashed short enough that a frontier holds thousands of them. */
function identityHash(url: string): string {
  return createHash('sha256').update(pageKey(url)).digest('base64url').slice(0, 12)
}

/**
 * Discovers a site's pages by following links breadth-first from the configured URL, one slice at
 * a time: each in-scope page is read once across every slice, never deeper than `maxDepth` links
 * from the start, and no more pages are admitted than `maxPages`. A slice ends at `endsAt` or
 * `maxListed` with a frontier the next slice resumes from, so a paced crawl reaches the whole site
 * over as many listing calls (and sync runs) as it needs. A crawl whose cap turned pages away is
 * truncated, and one where a page could not be read is incomplete, so neither lets an unlisted
 * page read as removed; a capped crawl still reads every page it admitted. A configured URL outside the include paths is still read for its links,
 * but not listed: `read` receives the scope a page and its redirects must stay within.
 */
export async function crawlSitePages<T>(
  scope: WebsiteScope,
  read: (page: WebsitePage, within: WebsiteScope, signal?: AbortSignal) => Promise<CrawledPage<T>>,
  limits: CrawlLimits,
  resume?: CrawlFrontier
): Promise<CrawlSlice<T>> {
  // Relative links resolve against the URL a page is finally served at, as a browser's would.
  const seed = (within: WebsiteScope) =>
    scopedPage(scope.site.baseUrl, within) ?? scopedPage(`${scope.site.baseUrl}/`, within)
  const listedStart = seed(scope)
  const startScope = listedStart ? scope : { ...scope, include: [] }
  const start = listedStart ?? seed(startScope)
  if (!start)
    throw new Error(
      'The website URL is excluded by the configured paths or disallowed by robots.txt'
    )
  let depth = resume?.depth ?? 0
  const within = () => (depth === 0 ? startScope : scope)
  // A resumed frontier is held to the current scope, which robots.txt may have narrowed since.
  const rescope = (urls: string[], target: WebsiteScope) =>
    urls.flatMap((url) => scopedPage(url, target) ?? [])
  let level = resume ? rescope(resume.level, within()) : [start]
  let next = resume ? rescope(resume.next, scope) : []
  const seen = new Set(resume?.seen ?? [identityHash(start.url)])
  const handedOff = new Map(Object.entries(resume?.handedOff ?? {}))
  let admitted = resume?.admitted ?? 1
  const listed: CrawlSlice<T>['listed'] = []
  const listedIds = new Set(resume?.listedIds ?? [])
  /** Admits a page the crawl has not met while `maxPages` allows; a full crawl is truncated. */
  const admit = (found: WebsitePage): 'admitted' | 'seen' | 'full' => {
    const identity = identityHash(found.url)
    if (seen.has(identity)) return 'seen'
    if (admitted >= limits.maxPages) {
      truncated = true
      return 'full'
    }
    seen.add(identity)
    admitted++
    return 'admitted'
  }
  // A frontier names pages on the site's own origin by path, which resolves back against it, so
  // thousands of long URLs fit in one cursor.
  // A path starting `//` would read back as another host, so such a URL stays whole.
  const shortUrl = ({ url }: WebsitePage) =>
    url.startsWith(`${scope.site.origin}/`) && !url.startsWith(`${scope.site.origin}//`)
      ? url.slice(scope.site.origin.length)
      : url
  const withdrawn: T[] = []
  const listedTotal = () => (resume?.listed ?? 0) + listed.length
  let truncated = resume?.capped ?? false
  let incomplete = false
  const slice = (frontier?: CrawlFrontier): CrawlSlice<T> => ({
    listed,
    withdrawn,
    listedTotal: listedTotal(),
    truncated,
    incomplete,
    ...(frontier ? { frontier } : {}),
  })
  while (level.length || next.length) {
    // A level emptied by a narrower scope on resume still leads on to the next one.
    if (!level.length) {
      level = next
      next = []
      depth++
      continue
    }
    // Advances by the pages actually read, so canonical pages appended to the level are read too.
    for (let offset = 0; offset < level.length; ) {
      if (
        limits.signal?.aborted ||
        (limits.endsAt !== undefined && Date.now() >= limits.endsAt) ||
        (limits.maxListed !== undefined && listed.length >= limits.maxListed) ||
        (limits.maxDocuments !== undefined &&
          listed.length + withdrawn.length >= limits.maxDocuments)
      )
        return slice({
          depth,
          level: level.slice(offset).map(shortUrl),
          next: next.map(shortUrl),
          seen: [...seen],
          handedOff: Object.fromEntries(handedOff),
          listedIds: [...listedIds],
          admitted,
          listed: listedTotal(),
          capped: truncated,
        })
      const batch = level.slice(offset, offset + CRAWL_CONCURRENCY)
      offset += batch.length
      const results = await mapSettledWithConcurrency(batch, CRAWL_CONCURRENCY, (page) =>
        read(page, within(), limits.signal)
      )
      for (const [index, result] of results.entries()) {
        const page = batch[index]
        if (!page) continue
        if (result.status === 'rejected') {
          incomplete = true
          continue
        }
        const { value, listedAs, links, base } = result.value
        const inScope = depth > 0 || listedStart
        if (inScope && result.value.withdrawn) withdrawn.push(value)
        const { canonical } = result.value
        const requested = identityHash(page.url)
        const self = listedAs ? identityHash(listedAs.url) : requested
        // A redirect makes the requested URL another name for the page it served.
        if (self !== requested) handedOff.set(requested, self)
        let handOff = false
        if (canonical && inScope) {
          const canonicalId = identityHash(canonical.url)
          const admission = admit(canonical)
          if (admission === 'admitted') {
            level.push(canonical)
            handOff = true
          } else if (admission === 'seen') {
            // A canonical page queued for the next depth is read at this one, as if linked here.
            const queued = next.findIndex((found) => identityHash(found.url) === canonicalId)
            if (queued !== -1) level.push(...next.splice(queued, 1))
            // Follow the chain of hand-offs from the canonical page; one leading back here is a cycle.
            const visited = new Set([self])
            let target = canonicalId
            for (let after = handedOff.get(target); after && !visited.has(target); ) {
              visited.add(target)
              target = after
              after = handedOff.get(target)
            }
            handOff = target !== self
          }
          if (handOff) handedOff.set(self, canonicalId)
        }
        // A page another read already listed, under any of its URLs, is that page.
        if (listedAs && inScope && !handOff && !listedIds.has(self)) {
          seen.add(self)
          listedIds.add(self)
          listed.push({ page: listedAs, value })
        }
        if (depth >= limits.maxDepth) continue
        let queued = 0
        for (const link of links) {
          const found = scopedPage(link, scope, base ?? page.url)
          const admission = found ? admit(found) : 'seen'
          if (admission === 'full') break
          if (admission === 'seen' || !found) continue
          next.push(found)
          queued++
        }
        // A start page that leads nowhere is more likely unread (a client-rendered site) than a
        // site of one page, so it does not prove the site's other pages are gone.
        if (depth === 0 && queued === 0 && !truncated) incomplete = true
      }
    }
    level = []
  }
  return slice()
}
