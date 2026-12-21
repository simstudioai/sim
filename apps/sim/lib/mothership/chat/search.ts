import { db } from '@sim/db'
import { copilotChats, copilotMessages } from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { ChatSearchMatch } from '@/lib/api/contracts/mothership-chats'
import { classifyTimestampCursor, preciseTimestampText } from '@/lib/api/list-query'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { settledAnswerPrefix, stripInteractiveCards } from '@/lib/mothership/chat/answer-text'
import { conversationModeSelection } from '@/lib/mothership/chat/intent'
import { listedChats } from '@/lib/mothership/chat/listing'
import { openableConversationModes } from '@/lib/mothership/chat/openable-modes'

/** A member searching the words of their own organization chats, from the chat sidebar. */
const searchOrganizationChatsOperation = defineOrganizationOperation({
  id: 'organization.chats.search',
  minimumRole: 'member',
  principalKinds: ['session'],
  capability: 'copilot.use',
})

const PAGE_SIZE = 20
/** Words of a search past this many are ignored; every word read must match. */
const MAX_TERMS = 8
/** Matching messages read per chat to find one whose visible text holds the words. */
const MESSAGES_READ_PER_CHAT = 3
const SEARCH_TIMEOUT_MS = 5000
const SNIPPET_CONTEXT_CHARS = 60
const SNIPPET_MAX_CHARS = 180

/**
 * The text the index covers, exactly as `copilot_messages_text_search_idx` declares it: the index
 * serves only a query that repeats its expression verbatim.
 */
const messageText = sql`left(coalesce(m.display_content, m.content) ->> 'content', 100000)`
const messageVector = sql`to_tsvector('simple'::regconfig, ${messageText})`

interface SearchInput {
  organizationId: string
  query: string
  cursor?: string
}

interface SearchPage {
  chats: ChatSearchMatch[]
  nextCursor: string | null
}

/** The last chat of a page. `updatedAt` is the database's own text, to the microsecond. */
type Cursor = z.infer<typeof cursorSchema>

/**
 * Only letters and digits reach the tsquery, so user input cannot supply operators.
 */
function searchTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  return [...new Set(words)].slice(0, MAX_TERMS)
}

/**
 * Every word must appear; the last also matches as a prefix, so a word still being typed finds
 * what it is the start of.
 */
function tsquery(terms: string[]): string {
  return terms.map((term, index) => (index === terms.length - 1 ? `${term}:*` : term)).join(' & ')
}

const cursorSchema = z.object({
  updatedAt: z.string().refine((value) => classifyTimestampCursor(value) === 'precise'),
  id: z.string().uuid(),
})

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url')
}

function decodeCursor(value: string): Cursor {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
  } catch {
    throw new OrchestrationError('validation', 'The search cursor is invalid. Search again.')
  }
}

/** Only assistant answers contain generated markup. A user can ask about the literal tags. */
function visibleText({ text, role }: MessageRow): string {
  // Remove complete cards before checking for tags cut off by the indexed prefix.
  const prose =
    role === 'user'
      ? text
      : settledAnswerPrefix(stripInteractiveCards(text).replace(/<source>[\s\S]*?<\/source>/g, ' '))
  return prose.replace(/\s+/g, ' ').trim()
}

/** A snippet is valid only if all terms survive removal of hidden markup. */
function snippetOf(text: string, terms: string[]): ChatSearchMatch['snippet'] {
  const found = new Set<string>()
  const matches: [number, number][] = []
  for (const word of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const lower = word[0].toLowerCase()
    let matched = false
    for (const [index, term] of terms.entries()) {
      if (index === terms.length - 1 ? lower.startsWith(term) : lower === term) {
        found.add(term)
        matched = true
      }
    }
    if (matched) matches.push([word.index, word.index + word[0].length])
  }
  if (found.size !== terms.length) return undefined
  const first = matches[0]
  if (!first) return undefined
  const start = Math.max(0, first[0] - SNIPPET_CONTEXT_CHARS)
  const end = Math.min(text.length, start + SNIPPET_MAX_CHARS)
  const leading = start > 0 ? '…' : ''
  const trailing = end < text.length ? '…' : ''
  const offset = leading.length - start
  return {
    text: `${leading}${text.slice(start, end)}${trailing}`,
    highlights: matches
      .filter(([from, to]) => from >= start && to <= end)
      .map(([from, to]): [number, number] => [from + offset, to + offset]),
  }
}

interface CandidateRow extends Record<string, unknown> {
  id: string
  mode: ChatSearchMatch['mode']
  title: string | null
  /** `updated_at` as Postgres prints it, so a cursor keeps its microseconds. */
  cursor_at: string
  title_match: boolean
}

interface MessageRow extends Record<string, unknown> {
  chat_id: string
  role: string
  text: string
  id: string
  cursor_at: string
}

/**
 * The caller's organization chats whose title or messages hold every word of a search, most
 * recently active first. It covers the chats the sidebar lists that the caller may still open:
 * Assistant chats always, agent chats with Build, plan chats with Build and Plan mode. A chat
 * matched only by hidden text (thinking, card payloads, citation markup) is left out, so a page
 * can hold fewer than its size while more pages follow.
 */
export const searchOrganizationChats = defineAuthorizedOrganizationUseCase({
  operation: searchOrganizationChatsOperation,
  async execute({ input, context }: OrganizationUseCaseContext<SearchInput>): Promise<SearchPage> {
    const terms = searchTerms(input.query)
    if (!terms.length) return { chats: [], nextCursor: null }
    const after = input.cursor ? decodeCursor(input.cursor) : undefined
    const { organization: modes } = await openableConversationModes(context)
    const query = tsquery(terms)

    const { candidates, snippets } = await db.transaction(
      async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${SEARCH_TIMEOUT_MS}`))
        const q = sql`to_tsquery('simple', ${query})`
        const keyset: SQL = after
          ? sql`AND (r.updated_at, r.id) < (${after.updatedAt}::timestamp, ${after.id}::uuid)`
          : sql``
        /**
         * The caller's chats first, then each probed on its own: equality on `chat_id` lets the
         * GIN index intersect one chat's postings with the words, rather than matching the words
         * across every chat.
         */
        const candidates = await tx.execute<CandidateRow>(sql`
          WITH readable AS MATERIALIZED (
            SELECT ${copilotChats.id} AS id, ${conversationModeSelection} AS mode,
              ${copilotChats.title} AS title, ${copilotChats.updatedAt} AS updated_at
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
          )
          SELECT r.id, r.mode, r.title, ${preciseTimestampText(sql`r.updated_at`)} AS cursor_at,
            to_tsvector('simple', coalesce(r.title, '')) @@ ${q} AS title_match
          FROM readable r
          WHERE (
            to_tsvector('simple', coalesce(r.title, '')) @@ ${q}
            OR EXISTS (
              SELECT 1 FROM ${copilotMessages} m
              WHERE m.chat_id = r.id AND m.deleted_at IS NULL AND ${messageVector} @@ ${q}
            )
          ) ${keyset}
          ORDER BY r.updated_at DESC, r.id DESC
          LIMIT ${PAGE_SIZE + 1}`)
        const snippets = new Map<string, NonNullable<ChatSearchMatch['snippet']>>()
        let pending = candidates.slice(0, PAGE_SIZE).map(({ id }) => ({
          chatId: id,
          before: null as string | null,
          messageId: null as string | null,
        }))
        // Hidden hits can precede the first visible one. Continue only those chats, in bounded batches.
        const deadline = Date.now() + SEARCH_TIMEOUT_MS
        while (pending.length) {
          if (Date.now() >= deadline)
            throw new OrchestrationError('internal', 'Chat search timed out')
          const messages = await tx.execute<MessageRow>(sql`
            SELECT c.chat_id, hit.id, hit.role, hit.text, ${preciseTimestampText(sql`hit.created_at`)} AS cursor_at
            FROM (VALUES ${sql.join(
              pending.map(
                ({ chatId, before, messageId }) =>
                  sql`(${chatId}::uuid, ${before}::timestamp, ${messageId}::uuid)`
              ),
              sql`, `
            )})
              AS c(chat_id, before_at, before_id)
            CROSS JOIN LATERAL (
              SELECT m.id, m.role, ${messageText} AS text, m.created_at
              FROM ${copilotMessages} m
              WHERE m.chat_id = c.chat_id AND m.deleted_at IS NULL AND ${messageVector} @@ ${q}
                AND (c.before_at IS NULL OR (m.created_at, m.id) < (c.before_at, c.before_id))
              ORDER BY m.created_at DESC, m.id DESC
              LIMIT ${MESSAGES_READ_PER_CHAT}
            ) hit
            ORDER BY c.chat_id, hit.created_at DESC, hit.id DESC`)
          pending = []
          let count = 0
          let previous: string | undefined
          for (const message of messages) {
            const id = message.chat_id
            if (snippets.has(id)) continue
            count = previous === id ? count + 1 : 1
            previous = id
            const snippet = snippetOf(visibleText(message), terms)
            if (snippet) snippets.set(id, snippet)
            else if (count === MESSAGES_READ_PER_CHAT)
              pending.push({ chatId: id, before: message.cursor_at, messageId: message.id })
          }
        }
        return { candidates, snippets }
      },
      { accessMode: 'read only', isolationLevel: 'repeatable read' }
    )

    const page = candidates.slice(0, PAGE_SIZE)
    const chats: ChatSearchMatch[] = []
    for (const row of page) {
      const snippet = snippets.get(row.id)
      if (!snippet && !row.title_match) continue
      chats.push({
        id: row.id,
        mode: row.mode,
        title: row.title,
        updatedAt: row.cursor_at,
        ...(snippet ? { snippet } : {}),
      })
    }
    const last = page[page.length - 1]
    return {
      chats,
      nextCursor:
        candidates.length > PAGE_SIZE && last
          ? encodeCursor({ updatedAt: last.cursor_at, id: last.id })
          : null,
    }
  },
})
