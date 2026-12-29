/**
 * An image, or an unclosed opener with the rest of its line in the capture group. Taking the rest of
 * the line keeps a run of unclosed openers linear: each would otherwise scan it again for a closer.
 */
const IMAGE = /!\[(?:(?:(?!\]\().)*\]\(.*?\)|(.*))/g

/** A link's text, then its URL or, as in {@link IMAGE}, the rest of the line when the URL never closes. */
const LINK = /\[([^[\]]*)\]\((?:.*?\)|(.*))/g

/**
 * Strips Markdown formatting to produce plain text.
 */
export function markdownToPlainText(md: string): string {
  let text = md
    .replace(IMAGE, (match, unclosed?: string) => (unclosed === undefined ? '' : match))
    .replace(LINK, (match, label: string, unclosed?: string) =>
      unclosed === undefined ? label : match
    )
    .replace(/#{1,6}\s+/g, '') // headings
    .replace(/(\*\*|__)(.*?)\1/g, '$2') // bold
    .replace(/(\*|_)(.*?)\1/g, '$2') // italic
    .replace(/~~(.*?)~~/g, '$1') // strikethrough
    .replace(/`{3}[\s\S]*?`{3}/g, '') // code blocks
    .replace(/`([^`]*)`/g, '$1') // inline code
    .replace(/^[ \t]*[-*+]\s+/gm, '') // list items
    .replace(/^[ \t]*\d+\.\s+/gm, '') // ordered list items
    .replace(/^[ \t]*>\s+/gm, '') // blockquotes
    .replace(/---+/g, '') // horizontal rules
  text = text.replace(/\s+/g, ' ').trim()
  return text
}
