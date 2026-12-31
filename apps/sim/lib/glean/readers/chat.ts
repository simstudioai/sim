import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { truncateAtCodePoint } from '@sim/utils/string'
import { z } from 'zod'
import { readGleanPage } from '@/lib/glean/artifacts'
import { GleanGoneError, GleanUnreadableError } from '@/lib/glean/errors'
import { checkGleanAnswer, type GleanMcp } from '@/lib/glean/mcp'
import type { GleanReader } from '@/lib/glean/readers/reader'
import { gleanListingPositionSchema, searchGleanStep } from '@/lib/glean/search'
import type { GleanSearchResult } from '@/lib/glean/search-results'
import { GLEAN_MAX_FILE_BYTES } from '@/lib/glean/transport'
import type { GleanChatCitation, GleanChatMessage, GleanOtherRef } from '@/lib/glean/types'

const logger = createLogger('GleanChatReader')

const CHAT_PATH = /^\/chat\/([\w-]+)\/?$/
/** A snippet starts with the first question, as `# User: ...`. */
const FIRST_QUESTION = /^#? ?User: (.+)/
const QUESTION_TITLE_LENGTH = 80

/** `2026-12-12 01:17:30.476137 +0000 UTC`, as Glean writes a message's time. */
const MESSAGE_TIME = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d{1,3})?)\d* ([+-]\d\d):?(\d\d)\b/
/**
 * Glean lists a chat as changed some seconds after the time of its last message, likely since that
 * is when an answer starts. A message missing from so short a time after it is not noticed.
 */
const END_LEEWAY_MS = 60_000

/** The types Glean's API names that are not part of the conversation. */
const STEP_TYPES: ReadonlySet<string> = new Set([
  'UPDATE',
  'CONTEXT',
  'CONTROL',
  'CONTROL_START',
  'CONTROL_FINISH',
  'CONTROL_CANCEL',
  'CONTROL_RETRY',
  'CONTROL_UNKNOWN',
  'DEBUG',
  'DEBUG_EXTERNAL',
  'ERROR',
  'HEADING',
  'WARNING',
  'SERVER_TOOL',
])

const ROLES: Record<string, GleanChatMessage['role'] | undefined> = {
  user: 'user',
  assistant: 'assistant',
  glean_ai: 'assistant',
}

const timeSchema = z.string().transform((value, context): Date | undefined => {
  // What Glean writes where it has no time.
  if (value === '' || value.startsWith('0001-01-01')) return undefined
  const [, day, time, hours, minutes] = MESSAGE_TIME.exec(value) ?? []
  const date = new Date(day ? `${day}T${time}${hours}:${minutes}` : value)
  if (!Number.isNaN(date.getTime())) return date
  context.addIssue({ code: 'custom' })
  return z.NEVER
})

const namedSchema = z.object({
  title: z.string().nullish(),
  name: z.string().nullish(),
  url: z.string().nullish(),
})

/** The fields Glean's API documents. */
const citationSchema = z
  .object({
    sourceDocument: namedSchema.nullish(),
    sourceFile: namedSchema.nullish(),
    sourcePerson: namedSchema.nullish(),
    sourceCustomEntity: namedSchema.nullish(),
  })
  .transform((citation): GleanChatCitation => {
    const { sourceDocument, sourceFile, sourcePerson, sourceCustomEntity } = citation
    const source = sourceDocument ?? sourceFile ?? sourcePerson ?? sourceCustomEntity
    return {
      title: source?.title?.trim() || source?.name?.trim() || undefined,
      url: source?.url || undefined,
    }
  })

const chatSchema = z.object({
  session_id: z.string(),
  /** `SUCCESS` for a finished one. No other value has been seen. */
  status: z.string().toUpperCase().nullish(),
  created_at: timeSchema.nullish(),
  /** Only what tells them apart: a type of message Glean adds may look like no other. */
  messages: z.array(
    z.looseObject({
      role: z.string().toLowerCase().catch(''),
      message_type: z.string().default('CONTENT').catch('UNREADABLE'),
    })
  ),
})

/** A question or an answer. */
const contentSchema = z.object({
  content: z.string().nullish(),
  ts: timeSchema.nullish(),
  citations: z.array(citationSchema).nullish(),
  fragments: z
    .array(z.object({ text: z.string().nullish(), citation: citationSchema.nullish() }))
    .nullish(),
})

/** The time of any message, where it has one that can be read. */
const anyTimeSchema = timeSchema.optional().catch(undefined)

type Chat = z.infer<typeof chatSchema>

function refuse(field: string): never {
  throw new GleanUnreadableError('unexpected_shape', `read_document: ${field}`)
}

/** The ID of a chat; undefined for what else Glean keeps beside them, such as an agent's run. */
function chatIdOf({ link, type }: GleanSearchResult): string | undefined {
  if (type !== undefined && type !== 'chat') return undefined
  const id = CHAT_PATH.exec(URL.parse(link)?.pathname ?? '')?.[1]
  if (type && !id) throw new GleanUnreadableError('unexpected_shape', 'search: link')
  return id
}

function titleOf({ title, untitled, snippet }: GleanSearchResult): string {
  if (!untitled) return title
  const question = FIRST_QUESTION.exec(snippet)?.[1].trim()
  return question ? truncateAtCodePoint(question, QUESTION_TITLE_LENGTH) : 'Untitled chat'
}

function refTo(result: GleanSearchResult, externalId: string): GleanOtherRef {
  const { link, updatedAt } = result
  const title = titleOf(result)
  return {
    kind: 'chat',
    externalId,
    // With the title, since a chat that was only renamed may keep its date.
    versionKey: `${updatedAt.toISOString()} ${sha256Hex(title)}`,
    title,
    sourceUrl: link,
    updatedAt,
    ownedByCaller: true,
  }
}

function parseChat(json: string): Chat {
  let payload: unknown
  try {
    payload = JSON.parse(json)
  } catch {
    // A chat that was cut off ends in the middle of its JSON.
    refuse('a whole chat')
  }
  return checkGleanAnswer('read_document', chatSchema, payload)
}

/**
 * The questions and the answers, without the steps Glean took between them. What is of a type not
 * known here, such as a visual, is marked as left out, so that it does not cost the whole chat.
 */
function conversationIn({ messages }: Chat): GleanChatMessage[] {
  return messages.flatMap((message): GleanChatMessage[] => {
    const { role: author, message_type: type } = message
    if (STEP_TYPES.has(type)) return []
    if (type !== 'CONTENT') {
      logger.warn('Left out a message of an unknown type', { type })
      return [{ role: ROLES[author] ?? 'assistant', text: '', leftOut: true }]
    }
    const role = ROLES[author] ?? refuse('role')
    const { content, ts, citations, fragments } = checkGleanAnswer(
      'read_document',
      contentSchema,
      message
    )
    const text = content || (fragments ?? []).map((fragment) => fragment.text ?? '').join('')
    const cited = [
      ...(fragments ?? []).flatMap(({ citation }) => citation ?? []),
      ...(citations ?? []),
    ].filter(({ title, url }) => title || url)
    // A question without text can be a file alone, and its answer needs something to follow.
    if (role === 'assistant' && !text.trim() && cited.length === 0) return []
    return [{ role, text, ts: ts ?? undefined, citations: cited }]
  })
}

/**
 * Reads the Assistant chats the person started. What Glean gives of one comes over, with
 * `startMissing`, `endUnsure` and `unfinished` for what may not be in it, and a message of a type
 * not known here is marked in its place. One that gives nothing to read is refused.
 */
export function createChatReader(mcp: GleanMcp): GleanReader<'chat'> {
  return {
    requiredTools: ['search', 'read_document'],

    async discover({ cursor }) {
      const position = cursor ? gleanListingPositionSchema.parse(JSON.parse(cursor)) : undefined
      const { results, next } = await searchGleanStep(
        mcp,
        { app: 'assistant', owner: 'me' },
        position
      )
      return {
        refs: results.flatMap((result) => {
          const id = chatIdOf(result)
          return id ? [refTo(result, id)] : []
        }),
        nextCursor: next && JSON.stringify(next),
        hasMore: next !== undefined,
        coverage: 'full',
      }
    },

    async read(ref) {
      const { snippets = [] } = await readGleanPage(mcp, ref.sourceUrl)
      if (snippets.length !== 1) refuse('snippets')
      if (Buffer.byteLength(snippets[0]) > GLEAN_MAX_FILE_BYTES) {
        throw new GleanUnreadableError('too_large', 'The chat is over the size limit')
      }
      const chat = parseChat(snippets[0])
      if (chat.session_id !== ref.externalId) refuse('session_id')
      // Glean keeps a chat that was opened and never asked anything, which has nothing to bring.
      if (chat.messages.length === 0) throw new GleanGoneError()
      const messages = conversationIn(chat)
      // Every chat starts with a question, so one that does not has lost its start. What was left
      // out before it does not count, since a type not known here may come before a question.
      const first = messages.find(({ role, leftOut }) => role === 'user' || !leftOut)
      if (!first) {
        logger.warn('Glean gave a chat with nothing to read', {
          status: chat.status,
          types: [...new Set(chat.messages.map(({ message_type: type }) => type))],
        })
        refuse('messages')
      }

      // Not spread into `Math.max`, which a chat of very many steps would be too much for.
      const readTo = chat.messages.reduce(
        (last, { ts }) => Math.max(last, Number(anyTimeSchema.parse(ts) ?? 0)),
        0
      )
      const unfinished = Boolean(chat.status) && chat.status !== 'SUCCESS'
      if (unfinished) logger.info('Glean marks a chat as not finished', { status: chat.status })
      return {
        ...ref,
        kind: 'chat',
        createdAt: chat.created_at ?? undefined,
        messages,
        startMissing: first.role !== 'user',
        unfinished,
        endUnsure:
          readTo > 0 &&
          ref.updatedAt !== undefined &&
          ref.updatedAt.getTime() - readTo > END_LEEWAY_MS,
      }
    },
  }
}
