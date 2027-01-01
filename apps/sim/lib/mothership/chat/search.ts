import { db } from '@sim/db'
import { copilotChats, copilotMessages } from '@sim/db/schema'
import { forEachSearchOccurrence } from '@sim/utils/string'
import { and, type SQL, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { ChatSearchMatch } from '@/lib/api/contracts/mothership-chats'
import {
  classifyTimestampCursor,
  type CursorKey,
  keysetPage,
  preciseTimestampKey,
  preciseTimestampText,
  resumeKeyset,
  searchFilter,
  textKey,
} from '@/lib/api/list-query'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { passageWindow } from '@/lib/knowledge/search/snippet'
import { readableAnswerText } from '@/lib/mothership/chat/answer-text'
import { CREDENTIAL_SUBMISSION_PREFIX } from '@/lib/mothership/chat/credential-submission'
import { conversationModeSelection } from '@/lib/mothership/chat/intent'
import { listedChats } from '@/lib/mothership/chat/listing'
import { openableConversationModes } from '@/lib/mothership/chat/openable-modes'

const searchOrganizationChatsOperation = defineOrganizationOperation({
  id: 'organization.chats.search',
  pageRead: true,
  minimumRole: 'member',
  principalKinds: ['session'],
  capability: 'copilot.use',
})

const PAGE_SIZE = 20
/** Matching messages read per chat to find one whose visible text holds the words. */
const MESSAGES_READ_PER_CHAT = 20
/** Characters of a message a search reads, so a page never loads whole pasted files. */
const MESSAGE_READ_CHARS = 100_000
const SEARCH_TIMEOUT_MS = 5000
const SNIPPET_CONTEXT_CHARS = 30
const SNIPPET_MAX_CHARS = 180

interface SearchInput {
  organizationId: string
  query: string
  cursor?: string
}

interface SearchPage {
  chats: ChatSearchMatch[]
  nextCursor: string | null
}

/** The values of {@link CHAT_KEYS} for the last chat of a page. */
const cursorSchema = z.tuple([
  z.string().refine((value) => classifyTimestampCursor(value) === 'precise'),
  z.string().uuid(),
])

function encodeCursor(keys: CursorKey[]): string {
  return Buffer.from(JSON.stringify(keys)).toString('base64url')
}

function decodeCursor(value: string): CursorKey[] {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
  } catch {
    throw new OrchestrationError('validation', 'The search cursor is invalid. Search again.')
  }
}

/** Every word of the search must appear, in any order and anywhere within a longer word. */
function holdsEvery(text: SQL, terms: string[]): SQL | undefined {
  return and(...terms.map((term) => searchFilter(text, term)))
}

interface MatchedMessage {
  role: string
  text: string
}

interface ChatRow extends Record<string, unknown> {
  id: string
  mode: ChatSearchMatch['mode']
  title: string | null
  updated_at_key: string
  title_match: boolean
  messages: MatchedMessage[] | null
}

const CHAT_KEYS = [
  preciseTimestampKey(copilotChats.updatedAt, (row: ChatRow) => row.updated_at_key),
  textKey(copilotChats.id, (row: ChatRow) => row.id),
]

/**
 * The part of a message around its first match, or undefined when a word is only in hidden text.
 * Only answers carry generated markup; a person can ask about the literal tags.
 */
function snippetOf({ role, text }: MatchedMessage, terms: string[]): ChatSearchMatch['snippet'] {
  const visible =
    role === 'user'
      ? text.replace(/\s+/g, ' ').trim()
      : readableAnswerText(text, MESSAGE_READ_CHARS)
  const matches: [number, number][] = []
  for (const term of terms) {
    const before = matches.length
    forEachSearchOccurrence(visible, term, (start, end) => matches.push([start, end]))
    if (matches.length === before) return undefined
  }
  matches.sort(([a, aEnd], [b, bEnd]) => a - b || bEnd - aEnd)

  const matchStart = matches[0][0]
  const contextStart = Math.max(0, matchStart - SNIPPET_CONTEXT_CHARS)
  const wordStart = contextStart && visible.indexOf(' ', contextStart - 1) + 1
  const { content, startOffset, endOffset } = passageWindow(
    visible,
    wordStart > 0 && wordStart <= matchStart ? wordStart : contextStart,
    SNIPPET_MAX_CHARS
  )
  const leading = startOffset > 0 ? '…' : ''
  const trailing = endOffset < visible.length ? '…' : ''
  const offset = leading.length - startOffset
  return {
    text: `${leading}${content}${trailing}`,
    highlights: matches
      .filter(([, end]) => end <= endOffset)
      .map(([start, end]): [number, number] => [start + offset, end + offset]),
  }
}

/**
 * The caller's organization chats whose title, or one of whose messages, holds every word of a
 * search, most recently active first. It covers the chats the sidebar lists that the caller may
 * still open, without the turns the transcript does not show as messages: those Sim started itself
 * and credential card submissions.
 * Unless its title matches, a chat whose newest {@link MESSAGES_READ_PER_CHAT} matches are all
 * hidden text is left out, so a page can be short, or empty, while more follow.
 *
 * It reads the caller's messages through their chats rather than a text index: one person's
 * history is small, while an index would cover, and slow every write to, everyone's messages.
 */
export const searchOrganizationChats = defineAuthorizedOrganizationUseCase({
  operation: searchOrganizationChatsOperation,
  async execute({ input, context }: OrganizationUseCaseContext<SearchInput>): Promise<SearchPage> {
    const terms = [...new Set(input.query.toLowerCase().split(/\s+/).filter(Boolean))]
    if (!terms.length) return { chats: [], nextCursor: null }
    const after = resumeKeyset(
      CHAT_KEYS,
      input.cursor ? decodeCursor(input.cursor) : undefined,
      'desc'
    )
    const { organization: modes } = await openableConversationModes(context)
    const messageText = sql`left(coalesce(m.display_content, m.content) ->> 'content', ${MESSAGE_READ_CHARS})`

    const rows = await db.transaction(
      async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${SEARCH_TIMEOUT_MS}`))
        return tx.execute<ChatRow>(sql`
          SELECT r.id, r.mode, r.title, ${preciseTimestampText(sql`r.updated_at`)} AS updated_at_key,
            r.title_match, found.messages
          FROM (
            SELECT ${copilotChats.id} AS id, ${conversationModeSelection} AS mode,
              ${copilotChats.title} AS title, ${copilotChats.updatedAt} AS updated_at,
              coalesce(${holdsEvery(sql`${copilotChats.title}`, terms)}, false) AS title_match
            FROM ${copilotChats}
            WHERE ${copilotChats.userId} = ${context.userId}
              AND ${copilotChats.organizationId} = ${context.organizationId}
              AND ${copilotChats.type} = 'mothership'
              AND ${copilotChats.deletedAt} IS NULL
              AND ${copilotChats.config}->'benchmark' IS NULL
              AND ${listedChats()}
              AND ${conversationModeSelection} IN (${sql.join(
                modes.map((mode) => sql`${mode}`),
                sql`, `
              )})
              ${after ? sql`AND ${after}` : sql``}
            ORDER BY ${copilotChats.updatedAt} DESC, ${copilotChats.id} DESC
          ) r
          CROSS JOIN LATERAL (
            SELECT json_agg(json_build_object('role', hit.role, 'text', hit.text)
              ORDER BY hit.created_at DESC, hit.id DESC) AS messages
            FROM (
              SELECT m.id, m.role, m.created_at, ${messageText} AS text
              FROM ${copilotMessages} m
              WHERE m.chat_id = r.id AND m.deleted_at IS NULL
                AND m.content ->> 'origin' IS NULL AND ${holdsEvery(messageText, terms)}
                AND NOT (m.role = 'user' AND starts_with(${messageText}, ${`${CREDENTIAL_SUBMISSION_PREFIX}{`}))
              ORDER BY m.created_at DESC, m.id DESC
              LIMIT ${MESSAGES_READ_PER_CHAT}
            ) hit
          ) found
          WHERE r.title_match OR found.messages IS NOT NULL
          ORDER BY r.updated_at DESC, r.id DESC
          LIMIT ${PAGE_SIZE + 1}`)
      },
      { accessMode: 'read only' }
    )

    const { data, nextCursorKeys } = keysetPage(CHAT_KEYS, [...rows], PAGE_SIZE)
    return {
      chats: data.flatMap(({ id, mode, title, title_match, messages }) => {
        let snippet: ChatSearchMatch['snippet']
        for (const message of messages ?? []) {
          snippet = snippetOf(message, terms)
          if (snippet) break
        }
        if (!title_match && !snippet) return []
        return [{ id, mode, title, ...(snippet ? { snippet } : {}) }]
      }),
      nextCursor: nextCursorKeys && encodeCursor(nextCursorKeys),
    }
  },
})
