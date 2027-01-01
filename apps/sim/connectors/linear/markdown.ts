/**
 * An escaped character, an image, or an unclosed opener with the rest of its line. All but the image
 * are captured so they are kept. Escapes come first so `\!` does not open an image. Taking the whole
 * line keeps a run of unclosed openers linear: each would otherwise scan it for a closer.
 */
const IMAGE = /(\\[\s\S])|!\[(?:(?!\]\().)*\]\(.*?\)|(!\[.*)/g

/**
 * An escaped character, a link's text, or a link whose URL never closes, kept as {@link IMAGE} does.
 * Escapes come first so `\[` neither opens a link nor ends the text of one.
 */
const LINK = /(\\[\s\S])|\[((?:\\[\s\S]|[^[\]\\])*)\]\(.*?\)|(\[(?:\\[\s\S]|[^[\]\\])*\]\(.*)/g

/**
 * Strips Markdown formatting to produce plain text.
 */
export function markdownToPlainText(md: string): string {
  let text = md
    .replace(IMAGE, '$1$2')
    .replace(LINK, '$1$2$3')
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
