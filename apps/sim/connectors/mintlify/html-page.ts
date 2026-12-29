import { htmlToPlainText } from '@/connectors/utils'

/**
 * Here and in {@link MAIN_REGIONS}, an opener that never closes takes the rest of the page. That
 * keeps a run of unclosed openers linear: each would otherwise scan the page for a closer.
 */
const HTML_COMMENT = /<!--[\s\S]*?-->|(<!--[\s\S]*)/g

/** Elements whose *text content* is markup/data, never prose. */
const NON_CONTENT_OPENER = /<(script|style|noscript|template|svg|head)\b/gi

/**
 * Drops each non-content element in page order, so a `<script>` written inside a stylesheet goes with
 * the stylesheet. Once one tag has no closer ahead, no later one has either, so it is not looked for
 * again.
 */
function dropNonContent(html: string): string {
  const unclosed = new Set<string>()
  let kept = ''
  let end = 0
  for (const { 1: name, index } of html.matchAll(NON_CONTENT_OPENER)) {
    const tag = name.toLowerCase()
    if (index < end || unclosed.has(tag)) continue
    const element = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, 'iy')
    element.lastIndex = index
    if (!element.test(html)) {
      unclosed.add(tag)
      continue
    }
    kept += `${html.slice(end, index)} `
    end = element.lastIndex
  }
  return kept + html.slice(end)
}

/** `<main>` / `<article>` body, the prose region of a rendered docs page. */
const MAIN_REGIONS = ['main', 'article'].map(
  (tag) => new RegExp(`<${tag}\\b(?:[^>]*>([\\s\\S]*)</${tag}>|[\\s\\S]*)`, 'i')
)

/** The body of whichever main region starts first, if the page has one. */
function mainRegion(html: string): string | undefined {
  return MAIN_REGIONS.map((pattern) => pattern.exec(html))
    .filter((match) => match?.[1] !== undefined)
    .sort((a, b) => (a?.index ?? 0) - (b?.index ?? 0))[0]?.[1]
}

/**
 * Extracts prose from a full HTML document.
 *
 * The shared {@link htmlToPlainText} only removes tags, so a script's *contents*
 * survive as text. Every other connector feeds it fragment HTML from an API
 * field, where that is fine; this connector is the only one that hands it a whole
 * server-rendered page. On a Next.js-rendered docs site that is catastrophic —
 * `docs.sim.ai/introduction` yields 310KB of "text" of which 294KB is the RSC
 * flight payload and site-wide navigation JSON, which both swamps the real page
 * content in retrieval and makes every page's extraction near-identical.
 *
 * So non-content elements are dropped whole, and the `<main>`/`<article>` region
 * is preferred over the full document to shed chrome (nav, sidebar, footer).
 */
export function htmlPageToPlainText(html: string): string {
  const stripped = dropNonContent(
    html.replace(HTML_COMMENT, (_, unclosed?: string) => unclosed ?? ' ')
  )
  const text = htmlToPlainText(mainRegion(stripped) ?? stripped)

  /**
   * A site that renders its content entirely on the client leaves an empty
   * `<main>`; fall back to the whole document rather than reporting the page as
   * empty (which `getDocument` would turn into a dropped document).
   */
  return text || htmlToPlainText(stripped)
}
