import * as cheerio from 'cheerio'
import {
  assertHtmlStringWithinLimits,
  loadedHtmlToStructuredText,
} from '@/lib/file-parsers/html-parser'
import { decodeTextBuffer, decodeWindows1252 } from '@/lib/file-parsers/utils'
import { WEBSITE_CRAWLER_TOKEN } from '@/connectors/website/robots'

/** Page-level chrome repeated on every page, which would make every page's text look alike. */
const CHROME_SELECTOR =
  'body > header, body > footer, nav, [role="navigation"], [role="banner"], [role="contentinfo"]'

/** What a rendered page contributes to the index: its title, its text, and whether it opts out. */
export interface WebsitePageText {
  title: string
  text: string
  /** The page asks not to be indexed (`noindex` or `none` in its robots meta tag). */
  noindex: boolean
  /**
   * The links a crawl may follow from the page, as written (relative or absolute): none when the
   * page asks not to be followed, and never a link marked `rel="nofollow"`.
   */
  links: string[]
  /** The page's first `<base href>`, as written, which relative links resolve against. */
  baseHref?: string
  /** The page's `<link rel="canonical">` href, as written: the URL it says it is a copy of. */
  canonicalHref?: string
}

/**
 * Reads a rendered HTML page as structured text: headings, lists and tables survive, scripts and
 * styles do not, and the `<main>` or `<article>` region is preferred over the whole body. The
 * shared HTML size and markup limits apply before the page is parsed.
 */
export function extractPageText(html: string): WebsitePageText {
  assertHtmlStringWithinLimits(html)
  const $ = cheerio.load(html)
  const directives = robotsDirectives(
    $(`meta[name="robots" i], meta[name="${WEBSITE_CRAWLER_TOKEN}" i]`)
      .map((_, element) => $(element).attr('content') ?? '')
      .get()
      .join(',')
  )
  const title =
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('title').first().text().trim() ||
    $('h1').first().text().trim()
  // Read before the text walk, which drops the head's link elements.
  const canonicalHref = $('link[rel][href]')
    .filter((_, element) =>
      ($(element).attr('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical')
    )
    .first()
    .attr('href')
    ?.trim()
  // Read before page chrome is dropped: navigation is where most of a site's links live.
  const links = directives.nofollow
    ? []
    : $('a[href], area[href]')
        .filter(
          (_, element) =>
            !($(element).attr('rel') ?? '').toLowerCase().split(/\s+/).includes('nofollow')
        )
        .map((_, element) => $(element).attr('href') ?? '')
        .get()
        .filter(Boolean)
  $(CHROME_SELECTOR).remove()
  const region = ['main', 'article'].find((selector) => $(selector).length > 0) ?? 'body'
  const regionText = loadedHtmlToStructuredText($, region)
  // A client-rendered page leaves <main>/<article> empty; fall back to the body.
  const text = regionText || region === 'body' ? regionText : loadedHtmlToStructuredText($)
  const baseHref = $('base[href]').first().attr('href')?.trim()
  return {
    title,
    text,
    noindex: directives.noindex,
    links,
    ...(baseHref ? { baseHref } : {}),
    ...(canonicalHref ? { canonicalHref } : {}),
  }
}

const META_TAG = /<meta\s[^>]*>/gi
const TAG_ATTRIBUTE = /([^\s"'=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g

/**
 * The charset a page's `<meta>` tags declare in its first 1024 bytes, as the HTML spec's prescan
 * reads them: a `charset` attribute, or the `content` of an `http-equiv="Content-Type"` tag.
 * Comments are skipped, and so is `charset=` text inside any other attribute.
 */
function metaCharset(body: Buffer): string | undefined {
  const head = body
    .subarray(0, 1024)
    .toString('latin1')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
  for (const [tag] of head.matchAll(META_TAG)) {
    const attributes = new Map(
      [...tag.slice(5).matchAll(TAG_ATTRIBUTE)].map(([, name, ...values]) => [
        name.toLowerCase(),
        values.find((value) => value !== undefined) ?? '',
      ])
    )
    const label =
      attributes.get('charset')?.trim() ||
      (attributes.get('http-equiv')?.toLowerCase() === 'content-type'
        ? /charset\s*=\s*["']?([\w.:-]+)/i.exec(attributes.get('content') ?? '')?.[1]
        : undefined)
    // Bytes a parser can read a <meta> tag from are not UTF-16, so the spec reads that as UTF-8.
    if (label) return /^utf-?16/i.test(label) ? 'utf-8' : label
  }
  return undefined
}

/**
 * A page's bytes as text. A byte order mark decides first, then the charset its Content-Type or
 * `<meta>` tag declares. Without either the shared text decoder applies: UTF-8 when the bytes are
 * valid UTF-8, else Windows-1252, so a page is never read with replacement characters for every
 * non-ASCII byte.
 */
export function decodePage(body: Buffer, contentType: string): string {
  const bom =
    (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) ||
    (body[0] === 0xff && body[1] === 0xfe) ||
    (body[0] === 0xfe && body[1] === 0xff)
  const label = bom
    ? undefined
    : (/;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1] ?? metaCharset(body))
  let encoding: string | undefined
  try {
    encoding = label ? new TextDecoder(label).encoding : undefined
  } catch {}
  if (encoding === 'windows-1252') return decodeWindows1252(body)
  if (!encoding || encoding === 'utf-8' || encoding === 'replacement')
    return decodeTextBuffer(body).text
  return new TextDecoder(encoding).decode(body)
}

/** X-Robots-Tag directives that take a value, which are not a crawler name before a colon. */
const VALUED_DIRECTIVES = new Set([
  'unavailable_after',
  'max-snippet',
  'max-image-preview',
  'max-video-preview',
])

/** What a page's robots directives ask of this crawler. */
export interface RobotsDirectives {
  /** `noindex` or `none`: leave the page out of the index. */
  noindex: boolean
  /** `nofollow` or `none`: do not follow the page's links. */
  nofollow: boolean
}

/**
 * The directives a robots `<meta>` tag's content or an `X-Robots-Tag` header gives this crawler:
 * each directive, either unqualified or after this crawler's name
 * (`SimBot: noindex`). Only a directive right after another crawler's name is left to that
 * crawler, and a valued directive (`max-image-preview: none`) is never read as its value.
 * Repeated headers arrive joined by commas, which hides where one ends, so a crawler name never
 * carries over to the directives after it: an unqualified `noindex` is never mistaken for another
 * crawler's.
 */
export function robotsDirectives(value: string | null | undefined): RobotsDirectives {
  const token = WEBSITE_CRAWLER_TOKEN.toLowerCase()
  const directives = (value ?? '').split(',').flatMap((part) => {
    const directive = part.trim().toLowerCase()
    const named = /^([\w-]+)\s*:\s*(.*)$/.exec(directive)
    // Some pages separate directives with spaces (`noindex nofollow`) rather than commas.
    if (!named) return directive.split(/\s+/)
    if (VALUED_DIRECTIVES.has(named[1]) || named[1] !== token) return []
    // After this crawler's name, a valued directive (`SimBot: max-image-preview: none`) is still
    // never read as its value.
    const valued = /^([\w-]+)\s*:/.exec(named[2])
    return valued && VALUED_DIRECTIVES.has(valued[1]) ? [] : named[2].split(/\s+/)
  })
  return {
    noindex: directives.some((directive) => directive === 'noindex' || directive === 'none'),
    nofollow: directives.some((directive) => directive === 'nofollow' || directive === 'none'),
  }
}
