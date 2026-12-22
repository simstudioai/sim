/**
 * Finds the workspace files a markdown document embeds as images.
 *
 * Lives under `server/` rather than beside its pure sibling in `lib/uploads/utils` so that `marked`
 * stays out of the client bundles that import the single-`src` grammar.
 */
import { Parser } from 'htmlparser2'
import { Marked, type Token } from 'marked'
import {
  type EmbeddedFileRef,
  extractEmbeddedFileRef,
  storedFileId,
} from '@/lib/uploads/utils/embedded-image-ref'
import type { EditableFileOwner } from '@/lib/workspace-files/ownership'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'

/** Hard cap on embedded images collected for a bulk export bundle. */
export const MAX_EMBEDDED_IMAGES = 50

/**
 * How many tags may be open at once before a scan of `content` stops where it is. The parser
 * searches them all at each closing tag, so a longer document, which can hold more of those, gets
 * fewer. Tags left unclosed add up, such as a `<name>` placeholder on each line of a guide.
 */
function maxOpenTags(content: string): number {
  return Math.max(256, Math.floor(2_000_000_000 / content.length))
}

/**
 * How a scan ended: at a reference its visitor `accepted`, at the document's end, or `stopped` before
 * it, so that references further on are unknown.
 */
type ScanEnd = 'accepted' | 'finished' | 'stopped'

/**
 * A parser of this module's own, not the `marked` singleton: the public share's referenced-by-doc
 * gate authorizes against what this returns, and a global `marked.use()` elsewhere in the process
 * must not be able to redefine an authorization boundary.
 */
const markdown = new Marked()

/** Children hang off `tokens`, except on tables (per cell) and lists (per item). */
function childrenOf(token: Token): Token[] {
  if (token.type === 'table') {
    return [...token.header, ...token.rows.flat()].flatMap((cell) => cell.tokens)
  }
  if (token.type === 'list') return token.items
  return 'tokens' in token && token.tokens ? token.tokens : []
}

/**
 * The de-duplicated workspace keys and file ids `content` embeds **as images**, bounded to
 * {@link MAX_EMBEDDED_IMAGES} references combined. Covers markdown images (`![alt](src)`, including
 * the reference form the lexer resolves) and `<img>` tags in raw HTML.
 *
 * Parsed with the markdown lexer rather than scanned as text, because only a parser can tell an
 * embed from a mention. A document *about* the files API — prose, an inline `` `/api/files/view/{id}` ``,
 * a fenced request sample — is full of strings that look like embed URLs but display nothing, and
 * counting them as assets made every such document export as a zip with an empty `assets/` folder.
 * Links are excluded for the same reason: a link is navigated to, not displayed, so it is neither an
 * exportable asset nor something a document's public share should cascade to.
 */
export function extractEmbeddedFileRefs(
  content: string,
  owner?: EditableFileOwner
): { keys: string[]; ids: string[] } {
  const { keys, ids } = collectEmbeddedFileRefs(content, MAX_EMBEDDED_IMAGES, owner)
  return { keys, ids }
}

/**
 * Every workspace file a document displays, with no export's asset-count limit, for a caller that
 * must not miss one: `complete` is false when the scan stopped before the document's end. `format` is
 * how the document is displayed, as in {@link hasEmbeddedFileRef}.
 */
export function listEmbeddedFileRefs(
  content: string,
  owner: EditableFileOwner,
  format: 'markdown' | 'html'
): { keys: string[]; ids: string[]; complete: boolean } {
  return collectEmbeddedFileRefs(content, Number.POSITIVE_INFINITY, owner, format)
}

function collectEmbeddedFileRefs(
  content: string,
  limit: number,
  owner?: EditableFileOwner,
  format: 'markdown' | 'html' = 'markdown'
): { keys: string[]; ids: string[]; complete: boolean } {
  const keys = new Set<string>()
  const ids = new Set<string>()
  const visit = format === 'html' ? visitHtmlFileRefs : visitEmbeddedFileRefs
  const end = visit(
    content,
    (ref) => {
      if ('key' in ref) keys.add(ref.key)
      else ids.add(ref.fileId)
      return keys.size + ids.size >= limit
    },
    owner
  )
  return { keys: [...keys], ids: [...ids], complete: end === 'finished' }
}

/**
 * Matches one stored image reference without imposing a bulk export's asset-count limit. `format`
 * is how the document is displayed: HTML is parsed as HTML, because the markdown lexer would read
 * its indented lines as code blocks and miss the images in them.
 */
export function hasEmbeddedFileRef(
  content: string,
  target: NonNullable<EmbeddedFileRef>,
  owner?: EditableFileOwner,
  format: 'markdown' | 'html' = 'markdown'
): boolean {
  const matches = (ref: NonNullable<EmbeddedFileRef>) =>
    'fileId' in target
      ? 'fileId' in ref && storedFileId(ref.fileId) === target.fileId
      : 'key' in ref && ref.key === target.key
  const visit = format === 'html' ? visitHtmlFileRefs : visitEmbeddedFileRefs
  return visit(content, matches, owner) === 'accepted'
}

/**
 * How a document stored as `mimeType` is displayed, for {@link hasEmbeddedFileRef}. A Sim page is
 * HTML: one written as Markdown page source is rendered before its images are looked for.
 */
export function embedScanFormat(mimeType: string): 'markdown' | 'html' {
  const type = mimeType.split(';')[0].trim().toLowerCase()
  const isHtml =
    type === 'text/html' || type === 'application/xhtml+xml' || type === SIM_PAGE_CONTENT_TYPE
  return isHtml ? 'html' : 'markdown'
}

/** Stops at the first accepted `<img>` reference in an HTML document. */
function visitHtmlFileRefs(
  content: string,
  visit: (ref: NonNullable<EmbeddedFileRef>) => boolean,
  owner?: EditableFileOwner
): ScanEnd {
  const tagLimit = maxOpenTags(content)
  let end: ScanEnd = 'finished'
  let openTags = 0
  const parser = new Parser({
    onopentag(name, attributes) {
      if (++openTags > tagLimit) {
        end = 'stopped'
        parser.pause()
        return
      }
      if (name !== 'img' || !attributes.src) return
      const ref = extractEmbeddedFileRef(attributes.src, owner)
      if (ref === null || !visit(ref)) return
      end = 'accepted'
      parser.pause()
    },
    onclosetag() {
      openTags--
    },
  })
  parser.write(content)
  if (end === 'finished') parser.end()
  return end
}

/** Stops at the first accepted reference; callers bound document bytes before parsing. */
function visitEmbeddedFileRefs(
  content: string,
  visit: (ref: NonNullable<EmbeddedFileRef>) => boolean,
  owner?: EditableFileOwner
): ScanEnd {
  const record = (src: string) => {
    const ref = extractEmbeddedFileRef(src, owner)
    return ref !== null && visit(ref)
  }

  let tokens: Token[]
  try {
    tokens = markdown.lexer(content)
  } catch {
    return 'stopped'
  }

  const tagLimit = maxOpenTags(content)
  let sourceDepth = 0
  let openTags = 0
  let end: ScanEnd = 'finished'
  /** A single streaming parser preserves raw HTML context across inline Markdown tokens. */
  const htmlParser = new Parser({
    onopentag(name, attributes) {
      if (++openTags > tagLimit) {
        end = 'stopped'
        htmlParser.pause()
      } else if (
        sourceDepth > 0 ||
        name === 'pre' ||
        name === 'code' ||
        name === 'kbd' ||
        name === 'script' ||
        name === 'style'
      ) {
        sourceDepth++
      } else if (name === 'img' && attributes.src && record(attributes.src)) {
        end = 'accepted'
        htmlParser.pause()
      }
    },
    onclosetag() {
      openTags--
      if (sourceDepth > 0) sourceDepth--
    },
  })

  /** An explicit stack avoids marked.walkTokens' accumulating result array. */
  const stack = [...tokens].reverse()
  while (stack.length > 0) {
    const token = stack.pop() as Token
    if (token.type === 'image' && sourceDepth === 0 && record(token.href)) return 'accepted'
    if (token.type === 'html') {
      htmlParser.write(token.text)
      if (end !== 'finished') return end
    }
    const children = childrenOf(token)
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
  }

  htmlParser.end()
  return end
}
