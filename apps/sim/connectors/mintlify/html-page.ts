import { htmlToPlainText } from '@/connectors/utils'

/**
 * Everything up to the last `close`. The patterns below run only inside it, since an opener past the
 * last closer would scan to the end of the page for one, at the square of the page's length when a
 * page repeats it.
 */
const reachOf = (close: string) => new RegExp(`^[\\s\\S]*${close}`, 'i')

function elementPatterns(tag: string) {
  const open = `<${tag}\\b[^<>]*>`
  const close = `</${tag}>`
  return {
    reach: reachOf(close),
    /** Each element, to its nearest closing tag. */
    each: new RegExp(`${open}[\\s\\S]*?${close}`, 'gi'),
    /** The first element's body, to the last closing tag. */
    body: new RegExp(`${open}([\\s\\S]*)${close}`, 'i'),
  }
}

/** Elements whose *text content* is markup/data, never prose. */
const NON_CONTENT_ELEMENTS = ['script', 'style', 'noscript', 'template', 'svg', 'head'].map(
  elementPatterns
)

/** `<main>`, else `<article>`: the prose region of a rendered docs page. */
const MAIN_REGIONS = ['main', 'article'].map(elementPatterns)

const HTML_COMMENT_REACH = reachOf('-->')
const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g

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
  let stripped = html.replace(HTML_COMMENT_REACH, (reach) =>
    reach.replace(HTML_COMMENT_PATTERN, ' ')
  )
  for (const { reach, each } of NON_CONTENT_ELEMENTS) {
    stripped = stripped.replace(reach, (part) => part.replace(each, ' '))
  }

  let region = stripped
  for (const { reach, body } of MAIN_REGIONS) {
    const main = reach.exec(stripped)?.[0].match(body)
    if (main) {
      region = main[1]
      break
    }
  }
  const text = htmlToPlainText(region)

  /**
   * A site that renders its content entirely on the client leaves an empty
   * `<main>`; fall back to the whole document rather than reporting the page as
   * empty (which `getDocument` would turn into a dropped document).
   */
  return text || htmlToPlainText(stripped)
}
