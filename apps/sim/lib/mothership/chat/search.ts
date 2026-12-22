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
import { recencyMultiplier, reciprocalRankScores } from '@/lib/knowledge/search/recency'
import { searchableAnswerText } from '@/lib/mothership/chat/answer-text'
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
const TOP_MATCHES = 3
const RANKING_WINDOW = 60
const CHAT_BATCH_SIZE = 10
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
  topMatches?: ChatSearchMatch[]
  chats: ChatSearchMatch[]
  nextCursor: string | null
}

/** The last chat of a page. `updatedAt` is the database's own text, to the microsecond. */
type Cursor = z.infer<typeof cursorSchema>

/** PostgreSQL indexes addresses and hostnames as whole lexemes, including their punctuation. */
function* searchWords(text: string) {
  for (const chunk of text.matchAll(/[\p{L}\p{N}]+(?:[._@-]+[\p{L}\p{N}]+)*/gu)) {
    const value = chunk[0]
    if (
      !/[._@-]/.test(value) ||
      /^(?:[\p{L}\p{N}._-]+@)?[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+$/u.test(value)
    ) {
      yield { word: value, index: chunk.index }
    } else {
      for (const part of chunk[0].matchAll(/[\p{L}\p{N}]+/gu)) {
        yield { word: part[0], index: chunk.index + part.index }
      }
    }
  }
}

function searchTerms(query: string): string[] {
  const words = Array.from(searchWords(query), ({ word }) => word.toLowerCase())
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
  const prose = role === 'user' ? text : searchableAnswerText(text)
  return prose.replace(/\s+/g, ' ').trim()
}

/** A snippet is valid only if all terms survive removal of hidden markup. */
function snippetOf(text: string, terms: string[]): ChatSearchMatch['snippet'] {
  const found = new Set<string>()
  const matches: [number, number][] = []
  for (const { word, index: from } of searchWords(text)) {
    const lower = word.toLowerCase()
    let matched = false
    for (const [index, term] of terms.entries()) {
      if (index === terms.length - 1 ? lower.startsWith(term) : lower === term) {
        found.add(term)
        matched = true
      }
    }
    if (matched) matches.push([from, from + word.length])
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
  title_score: number
  title_phrase: boolean
}

interface MessageRow extends Record<string, unknown> {
  chat_id: string
  role: string
  text: string
  id: string
  cursor_at: string
}

interface Hit {
  score: number
  phrase: boolean
  snippet?: ChatSearchMatch['snippet']
}

interface RankedChat {
  id: string
  match: ChatSearchMatch
  title?: Hit
  user?: Hit
  assistant?: Hit
}

function compareHits(a: Hit, b: Hit) {
  return Number(b.phrase) - Number(a.phrase) || b.score - a.score
}

/** Each chat gets at most one vote per source. Preserve chronological order for equal scores. */
function topMatches(rows: RankedChat[], query: string) {
  const lists = (['title', 'user', 'assistant'] as const).map((source) =>
    rows
      .flatMap((row) => {
        const hit = row[source]
        return hit ? [{ id: row.id, hit }] : []
      })
      .sort((a, b) => compareHits(a.hit, b.hit))
  )
  const scores = reciprocalRankScores(lists)
  const now = new Date()
  return rows
    .map(({ id, match, title, user, assistant }) => ({
      match,
      exactTitle: match.title?.trim().toLowerCase() === query.trim().toLowerCase(),
      phrase: Boolean(title?.phrase || user?.phrase || assistant?.phrase),
      score: (scores.get(id) ?? 0) * recencyMultiplier(new Date(match.updatedAt), now),
    }))
    .sort(
      (a, b) =>
        Number(b.exactTitle) - Number(a.exactTitle) ||
        Number(b.phrase) - Number(a.phrase) ||
        b.score - a.score
    )
    .slice(0, TOP_MATCHES)
    .map(({ match }) => match)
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

    const { candidates, results } = await db.transaction(
      async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${SEARCH_TIMEOUT_MS}`))
        const q = sql`to_tsquery('simple', ${query})`
        const phrase = sql`phraseto_tsquery('simple', ${terms.join(' ')})`
        const title = sql`to_tsvector('simple', coalesce(r.title, ''))`
        const windowSize = after ? PAGE_SIZE : RANKING_WINDOW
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
            ${title} @@ ${q} AS title_match,
            ts_rank_cd(${title}, ${q}, 1) AS title_score,
            ${title} @@ ${phrase} AS title_phrase
          FROM readable r
          WHERE (
            ${title} @@ ${q}
            OR EXISTS (
              SELECT 1 FROM ${copilotMessages} m
              WHERE m.chat_id = r.id AND m.deleted_at IS NULL AND ${messageVector} @@ ${q}
            )
          ) ${keyset}
          ORDER BY r.updated_at DESC, r.id DESC
          LIMIT ${windowSize + 1}`)
        const results = new Map<string, RankedChat>()
        const window = candidates.slice(0, windowSize)
        for (const row of window) {
          results.set(row.id, {
            id: row.id,
            match: { id: row.id, mode: row.mode, title: row.title, updatedAt: row.cursor_at },
            title: row.title_match
              ? { score: row.title_score, phrase: row.title_phrase }
              : undefined,
          })
        }
        const deadline = Date.now() + SEARCH_TIMEOUT_MS
        for (let start = 0; start < window.length; start += CHAT_BATCH_SIZE) {
          let pending = window.slice(start, start + CHAT_BATCH_SIZE).map(({ id }) => ({
            chatId: id,
            before: null as string | null,
            messageId: null as string | null,
          }))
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
            const visible = messages.flatMap((message) => {
              const text = visibleText(message)
              const snippet = snippetOf(text, terms)
              return snippet ? [{ message, text, snippet }] : []
            })
            // Score only the visible prose. Raw indexed text can include private reasoning.
            if (visible.length) {
              const scores = await tx.execute<{
                position: number
                score: number
                phrase: boolean
              }>(sql`
              SELECT ord::int - 1 AS position, ts_rank_cd(vector, ${q}, 1) AS score,
                vector @@ ${phrase} AS phrase
              FROM jsonb_array_elements_text(${JSON.stringify(visible.map(({ text }) => text))}::jsonb)
                WITH ORDINALITY AS v(body, ord)
              CROSS JOIN LATERAL (SELECT to_tsvector('simple', v.body) AS vector) t`)
              for (const { position, score, phrase } of scores) {
                const { message, snippet } = visible[position]
                const row = results.get(message.chat_id)
                if (!row) continue
                const source = message.role === 'user' ? 'user' : 'assistant'
                const hit = { score, phrase, snippet }
                const previous = row[source]
                if (!previous || compareHits(hit, previous) < 0) row[source] = hit
              }
            }
            // Only the chronological page must chase hidden-only batches to completion.
            if (start >= PAGE_SIZE) continue
            let count = 0
            let previous: string | undefined
            for (const message of messages) {
              const id = message.chat_id
              const row = results.get(id)
              if (row?.user || row?.assistant) continue
              count = previous === id ? count + 1 : 1
              previous = id
              if (count === MESSAGES_READ_PER_CHAT)
                pending.push({ chatId: id, before: message.cursor_at, messageId: message.id })
            }
          }
        }
        return { candidates, results }
      },
      { accessMode: 'read only', isolationLevel: 'repeatable read' }
    )

    const visible = [...results.values()].filter((row) => row.title || row.user || row.assistant)
    for (const row of visible) {
      const { user, assistant } = row
      const best =
        user && assistant
          ? compareHits(user, assistant) <= 0
            ? user
            : assistant
          : (user ?? assistant)
      if (best) row.match.snippet = best.snippet
    }
    const top = after ? [] : topMatches(visible, input.query)
    // Consume a promoted row at the page boundary so "More results" never leads only to those rows.
    let end = PAGE_SIZE
    while (end < candidates.length && top.some(({ id }) => id === candidates[end].id)) end++
    const page = candidates.slice(0, end)
    const pageIds = new Set(page.map(({ id }) => id))
    const chats = visible.filter(({ id }) => pageIds.has(id)).map(({ match }) => match)
    const last = page[page.length - 1]
    return {
      chats,
      ...(top.length ? { topMatches: top } : {}),
      nextCursor:
        candidates.length > end && last
          ? encodeCursor({ updatedAt: last.cursor_at, id: last.id })
          : null,
    }
  },
})
