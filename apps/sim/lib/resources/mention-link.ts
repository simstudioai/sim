/**
 * The portable `@` mention link, `[label](sim:<kind>/<id>)`, shared by every reader and writer of
 * it: the Markdown editor's mention chips, comment bodies, and anything that parses them. One codec
 * so a label's escaping can never differ between the side that writes a mention and the side that
 * reads it back.
 */

/**
 * Matches one mention link at the start of the input. Group 1 is the escaped label, group 2 the
 * kind, group 3 the id. The label accepts backslash escapes so `[`/`]` in a name still round-trip.
 */
export const MENTION_LINK_SOURCE = String.raw`\[((?:\\.|[^\]\\])+)\]\(sim:([a-z_]+)\/([^)\s]+)\)`

/** Escapes `\`, `[` and `]` so a name cannot break the link syntax. */
export function escapeMentionLabel(label: string): string {
  return label.replace(/[\\[\]]/g, '\\$&')
}

/** Inverse of {@link escapeMentionLabel}. */
export function unescapeMentionLabel(label: string): string {
  return label.replace(/\\([\\[\]])/g, '$1')
}

/** The mention link for `kind`/`id`, shown as `label`. */
export function formatMentionLink(kind: string, id: string, label: string): string {
  return `[${escapeMentionLabel(label)}](sim:${kind}/${id})`
}
