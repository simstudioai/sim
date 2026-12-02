/**
 * The comment wire format shared by the browser and the server: size limits, and how a person is
 * `@`-mentioned inside a comment body. Kept free of server imports so the composer and the email
 * renderer read the exact same rules.
 */
import { formatMentionLink, MENTION_LINK_SOURCE, unescapeMentionLabel } from '@/lib/resources'

/** Longest comment body, in characters. */
export const FILE_COMMENT_BODY_MAX_CHARS = 5000

/** Longest passage a thread can be anchored to, in characters. */
export const FILE_COMMENT_QUOTE_MAX_CHARS = 5000

/** Characters kept on each side of the quoted passage to tell repeated passages apart. */
export const FILE_COMMENT_ANCHOR_CONTEXT_CHARS = 48

/** Most threads one file may hold. */
export const FILE_COMMENT_THREADS_PER_FILE_MAX = 500

/** Most comments one thread may hold, its opener included. */
export const FILE_COMMENT_COMMENTS_PER_THREAD_MAX = 200

/** Most distinct people one comment can notify by mentioning them. */
export const FILE_COMMENT_MENTIONS_MAX = 20

/** Every mention link in a body; only `user` mentions name people. */
const MENTION_LINK_RE = new RegExp(MENTION_LINK_SOURCE, 'g')

interface CommentBodySegment {
  kind: 'text' | 'mention'
  text: string
  /** The mentioned person, for a `mention` segment. */
  userId?: string
}

/** The body text that mentions `userId` under the display name `name`. */
export function formatPersonMention(userId: string, name: string): string {
  return formatMentionLink('user', userId, name)
}

/** Splits a comment body into plain text and person mentions, in order. */
export function parseCommentBody(body: string): CommentBodySegment[] {
  const segments: CommentBodySegment[] = []
  let cursor = 0
  for (const match of body.matchAll(MENTION_LINK_RE)) {
    if (match[2] !== 'user') continue
    const start = match.index
    if (start > cursor) segments.push({ kind: 'text', text: body.slice(cursor, start) })
    segments.push({ kind: 'mention', text: unescapeMentionLabel(match[1]), userId: match[3] })
    cursor = start + match[0].length
  }
  if (cursor < body.length) segments.push({ kind: 'text', text: body.slice(cursor) })
  return segments
}

/** The distinct people a comment body mentions, in first-mention order. */
export function mentionedUserIds(body: string): string[] {
  const ids = new Set<string>()
  for (const segment of parseCommentBody(body)) {
    if (segment.userId) ids.add(segment.userId)
  }
  return [...ids]
}

/** The body as a reader sees it: mentions shown as `@Name`. */
export function commentBodyToPlainText(body: string): string {
  return parseCommentBody(body)
    .map((segment) => (segment.kind === 'mention' ? `@${segment.text}` : segment.text))
    .join('')
}
