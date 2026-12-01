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
}

/**
 * Reads a rendered HTML page as structured text: headings, lists and tables survive, scripts and
 * styles do not, and the `<main>` or `<article>` region is preferred over the whole body. The
 * shared HTML size and markup limits apply before the page is parsed.
 */
export function extractPageText(html: string): WebsitePageText {
  assertHtmlStringWithinLimits(html)
  const $ = cheerio.load(html)
  const directives = $(`meta[name="robots" i], meta[name="${WEBSITE_CRAWLER_TOKEN}" i]`)
    .map((_, element) => $(element).attr('content') ?? '')
    .get()
    .join(',')
  const title =
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('title').first().text().trim() ||
    $('h1').first().text().trim()
  $(CHROME_SELECTOR).remove()
  const region = ['main', 'article'].find((selector) => $(selector).length > 0) ?? 'body'
  const regionText = loadedHtmlToStructuredText($, region)
  // A client-rendered page leaves <main>/<article> empty; fall back to the body.
  const text = regionText || region === 'body' ? regionText : loadedHtmlToStructuredText($)
  return { title, text, noindex: /\b(noindex|none)\b/i.test(directives) }
}

/** A charset a page declares in a `<meta>` tag, which the HTML spec looks for in its first 1024 bytes. */
const META_CHARSET = /<meta\s[^>]*?charset\s*=\s*["']?\s*([\w.:-]+)/i

/**
 * A page's bytes as text, in the charset its Content-Type or `<meta>` tag declares. Without a
 * declared charset the shared text decoder applies: UTF-8 when the bytes are valid UTF-8, else
 * Windows-1252, so a page is never read with replacement characters for every non-ASCII byte.
 */
export function decodePage(body: Buffer, contentType: string): string {
  const label =
    /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1] ??
    META_CHARSET.exec(body.subarray(0, 1024).toString('latin1'))?.[1]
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

/**
 * Whether an `X-Robots-Tag` header asks this crawler not to index the page: `noindex` or `none`,
 * either unqualified or after this crawler's name (`SimBot: noindex`). A directive after another
 * crawler's name applies to that crawler only.
 */
export function robotsHeaderNoindex(value: string | null): boolean {
  if (!value) return false
  const token = WEBSITE_CRAWLER_TOKEN.toLowerCase()
  let applies = true
  for (const part of value.split(',')) {
    let directive = part.trim().toLowerCase()
    const named = /^([\w-]+)\s*:\s*(.*)$/.exec(directive)
    if (named && !VALUED_DIRECTIVES.has(named[1])) {
      applies = named[1] === token
      directive = named[2]
    }
    if (applies && (directive === 'noindex' || directive === 'none')) return true
  }
  return false
}
