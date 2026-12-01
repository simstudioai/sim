import * as cheerio from 'cheerio'
import {
  assertHtmlStringWithinLimits,
  loadedHtmlToStructuredText,
} from '@/lib/file-parsers/html-parser'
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
