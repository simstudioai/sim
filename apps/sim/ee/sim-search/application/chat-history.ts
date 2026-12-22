import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats, copilotMessages, permissions, workspace } from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { truncateAtCodePoint } from '@sim/utils/string'
import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { ListMyChatHistoryInput } from '@/lib/api/contracts/mothership-assistant-tools'
import { UNREADABLE_CURSOR_MESSAGE } from '@/lib/api/cursor-binding'
import {
  classifyTimestampCursor,
  INVALID_CURSOR_MESSAGE,
  preciseTimestampText,
} from '@/lib/api/list-query'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import { listMyChatHistoryOperation } from '@/lib/knowledge/application/chat-operations'
import { type ConversationMode, conversationModeSelection } from '@/lib/mothership/chat/intent'
import { listedChats } from '@/lib/mothership/chat/listing'
import { requireOrganizationBuildPermission } from '@/lib/mothership/chat/organization-chats'
import { isPlanModeEnabled } from '@/lib/mothership/feature-flags'
import { isInboxTurn } from '@/lib/mothership/inbox/turns'
import { organizationRoutes } from '@/lib/navigation/paths'
import { stripInteractiveCards } from '@/ee/sim-search/application/chat-citations'

const DAY_MS = 86_400_000
const MAX_WINDOW_DAYS = 92
const DEFAULT_WINDOW_DAYS = 7
const DEFAULT_TOP_K = 50
/** Characters of each question and answer returned: a page stays small enough to read inline. */
const QUESTION_MAX_CHARS = 400
const ANSWER_EXCERPT_MAX_CHARS = 300
/** Answer characters read for an excerpt: enough to strip cards and citation tags from. */
const ANSWER_READ_CHARS = 4_000
/** Orders a message without a transcript `seq` after every numbered one, as transcripts read. */
const LAST_SEQ = sql.raw('2147483647')

/** The `config.surface` of a conversation the Search MCP `chat` tool started. */
export const SEARCH_MCP_CHAT_SURFACE = 'search_mcp'
/** The `config.surface` of a conversation the REST Assistant endpoint started. */
export const API_CHAT_SURFACE = 'api'

type ChatHistorySurface =
  'assistant' | 'agent' | 'slack' | typeof SEARCH_MCP_CHAT_SURFACE | typeof API_CHAT_SURFACE

/** What a chat started outside the app can be started from, besides Slack. */
const EXTERNAL_CHAT_SURFACES = [SEARCH_MCP_CHAT_SURFACE, API_CHAT_SURFACE] as const

interface ChatHistoryQuestion {
  /** When the question was asked, as an ISO datetime in UTC. */
  timestamp: string
  question: string
  chatId: string
  conversationUrl: string
  surface: ChatHistorySurface
  /** The start of Sim's answer, when asked for and the question was answered. */
  answerExcerpt?: string
}

type ChatHistoryPage = {
  /** The window read, as ISO datetimes: startDate inclusive, endDate exclusive. */
  window: { startDate: string; endDate: string }
  /** Every question in the window, returned on the first page only. */
  total?: number
  questions: ChatHistoryQuestion[]
  nextCursor?: string
}

type ChatHistorySort = 'newest' | 'oldest'

/**
 * Where the next page starts: the order and window of the first page (so a window that defaults
 * to "the last 7 days" does not move between pages), then the last question's stored time at full
 * precision and its id.
 */
const cursorSchema = z.tuple([
  z.enum(['newest', 'oldest']),
  z.iso.datetime(),
  z.iso.datetime(),
  z.string().refine((value) => classifyTimestampCursor(value) === 'precise'),
  z.string().uuid(),
])

interface ChatHistoryPosition {
  from: Date
  to: Date
  createdAt: string
  id: string
}

function encodeCursor(sort: ChatHistorySort, position: ChatHistoryPosition): string {
  return Buffer.from(
    JSON.stringify([
      sort,
      position.from.toISOString(),
      position.to.toISOString(),
      position.createdAt,
      position.id,
    ])
  ).toString('base64url')
}

function decodeCursor(cursor: string, sort: ChatHistorySort): ChatHistoryPosition {
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(cursor, 'base64url').toString()))
    if (parsed.success && parsed.data[0] !== sort)
      throw new OrchestrationError('validation', INVALID_CURSOR_MESSAGE)
    if (parsed.success) {
      const [, from, to, createdAt, id] = parsed.data
      const window = { from: new Date(from), to: new Date(to) }
      /** The cursor is not signed, so its window is held to the same bounds as a first page. */
      if (
        window.from < window.to &&
        window.to.getTime() - window.from.getTime() <= MAX_WINDOW_DAYS * DAY_MS
      )
        return { ...window, createdAt, id }
    }
  } catch (error) {
    if (error instanceof OrchestrationError) throw error
  }
  /** Worded as every other paged organization tool words it, search_people among them. */
  throw new OrchestrationError('validation', UNREADABLE_CURSOR_MESSAGE)
}

/** The window read: the end is now at the latest, the start a week before it unless given. */
function resolveWindow(input: ListMyChatHistoryInput): { from: Date; to: Date } {
  const now = new Date()
  const from = input.startDate ? new Date(input.startDate) : undefined
  if (from && from >= now)
    throw new OrchestrationError('validation', 'startDate is in the future; nothing was asked yet')
  /** Nothing was asked after now, so a later end only widens the read. */
  const to = input.endDate && new Date(input.endDate) < now ? new Date(input.endDate) : now
  const start = from ?? new Date(to.getTime() - DEFAULT_WINDOW_DAYS * DAY_MS)
  if (to <= start) throw new OrchestrationError('validation', 'endDate must be after startDate')
  if (to.getTime() - start.getTime() > MAX_WINDOW_DAYS * DAY_MS)
    throw new OrchestrationError(
      'validation',
      `The window is at most ${MAX_WINDOW_DAYS} days; page through a longer period in parts`
    )
  return { from: start, to }
}

/** Answer text as a reader sees it: no interactive cards, citation tags or runs of whitespace. */
function answerExcerpt(content: string | null): string | undefined {
  if (!content) return undefined
  const text = stripInteractiveCards(content)
    // The read is a prefix, so a thinking section can end past it; what follows its opening tag
    // is hidden text, never the answer.
    .replace(/<thinking>(?![\s\S]*<\/thinking>)[\s\S]*$/, '')
    .replace(/<source>[\s\S]*?<\/source>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text ? truncateAtCodePoint(text, ANSWER_EXCERPT_MAX_CHARS) : undefined
}

/**
 * The caller's own questions to Sim in this organization, newest first unless asked otherwise:
 * Assistant and agent chats in the organization (including those asked through the Slack app and
 * Search MCP `chat`), and home chats in the organization's workspaces the caller can still open.
 * Deleted conversations and messages, automated task and job turns, inbox email turns, workflow
 * copilot chats, benchmark runs and API chats that were not saved are left out. The caller is always the authenticated person;
 * no input names anyone else.
 */
export const listMyChatHistory = defineAuthorizedOrganizationUseCase({
  operation: listMyChatHistoryOperation,
  async execute({
    principal,
    input,
    context,
  }: OrganizationUseCaseContext<
    ListMyChatHistoryInput & { organizationId: string }
  >): Promise<ChatHistoryPage> {
    // actorless-unsupported: the chats listed are the person's own; a workflow run without a person is refused with a clear error before it gets an organization principal.
    const userId = requirePrincipalSubjectUserId(principal)
    const { organizationId } = context
    await requireOrganizationSearchAvailable(organizationId)
    const topK = input.topK ?? DEFAULT_TOP_K
    const sort: ChatHistorySort = input.sortBy ?? 'newest'
    /** A continuation reads the window its cursor fixed, whatever dates come with it. */
    const after = input.cursor ? decodeCursor(input.cursor, sort) : undefined
    const { from, to } = after ?? resolveWindow(input)
    const window = { startDate: from.toISOString(), endDate: to.toISOString() }

    /**
     * The organization's active workspaces the caller can open, as ids in the chat read itself:
     * every one for an organization admin or owner, otherwise those they hold a permission on.
     */
    const accessibleWorkspaceIds = isOrgAdminRole(context.role)
      ? sql`SELECT ${workspace.id} FROM ${workspace}
          WHERE ${workspace.organizationId} = ${organizationId} AND ${workspace.archivedAt} IS NULL`
      : sql`SELECT w.id FROM ${permissions} p JOIN ${workspace} w ON w.id = p.entity_id
          WHERE p.user_id = ${userId} AND p.entity_type = 'workspace'
            AND w.organization_id = ${organizationId} AND w.archived_at IS NULL`
    /**
     * Only conversations the caller may open now, as chat reads decide it: agent and plan chats
     * in the organization need Build, plan chats need Plan mode, and Assistant chats need neither.
     */
    const [canBuild, planEnabled] = await Promise.all([
      requireOrganizationBuildPermission(context).then(
        () => true,
        (error: unknown) => {
          if (error instanceof OrchestrationError && error.code === 'forbidden') return false
          throw error
        }
      ),
      isPlanModeEnabled(userId),
    ])
    const organizationModes: ConversationMode[] = [
      'assistant',
      ...(canBuild ? (['agent'] as const) : []),
      ...(canBuild && planEnabled ? (['plan'] as const) : []),
    ]
    const workspaceModes: ConversationMode[] = [
      'agent',
      ...(planEnabled ? (['plan'] as const) : []),
    ]
    /** The caller's chats first: few per person, so the message read probes each chat's index. */
    const chats = await db
      .select({
        id: copilotChats.id,
        workspaceId: copilotChats.workspaceId,
        slack: sql<boolean>`coalesce(${copilotChats.externalConversationKey} LIKE 'slack:%', false)`,
        startedFrom: sql<string | null>`${copilotChats.config}->>'surface'`,
        mode: conversationModeSelection,
      })
      .from(copilotChats)
      .where(
        and(
          eq(copilotChats.userId, userId),
          eq(copilotChats.type, 'mothership'),
          or(
            and(
              eq(copilotChats.organizationId, organizationId),
              inArray(conversationModeSelection, organizationModes)
            ),
            and(
              sql`${copilotChats.workspaceId} IN (${accessibleWorkspaceIds})`,
              inArray(conversationModeSelection, workspaceModes)
            )
          ),
          isNull(copilotChats.deletedAt),
          sql`${copilotChats.config}->'benchmark' IS NULL`,
          listedChats()
        )
      )
    if (!chats.length)
      return after ? { window, questions: [] } : { window, total: 0, questions: [] }
    const chatById = new Map(chats.map((chat) => [chat.id, chat]))

    /**
     * The first reply to this question in transcript order (`seq`), before the chat's next
     * question, deleted or not; a range on the `seq` index, or for a message saved without a
     * `seq` the transcript's `seq NULLS LAST, created_at, id` order. The outer row is named in full: a single-table select leaves its
     * own columns unqualified, which inside these subqueries would resolve to the inner rows. Only
     * a prefix is read, as only an excerpt is returned.
     */
    const answer = input.includeAnswers
      ? sql<string | null>`CASE WHEN copilot_messages.seq IS NOT NULL THEN (
          SELECT left(coalesce(a.display_content, a.content)->>'content', ${ANSWER_READ_CHARS})
          FROM ${copilotMessages} a
          WHERE a.chat_id = copilot_messages.chat_id AND a.deleted_at IS NULL
            AND a.seq > copilot_messages.seq
            AND a.seq < coalesce((
              SELECT min(u.seq) FROM ${copilotMessages} u
              WHERE u.chat_id = copilot_messages.chat_id AND u.role = 'user'
                AND u.seq > copilot_messages.seq), ${LAST_SEQ})
            AND a.role = 'assistant'
          ORDER BY a.seq
          LIMIT 1)
        ELSE (
          SELECT left(coalesce(a.display_content, a.content)->>'content', ${ANSWER_READ_CHARS})
          FROM ${copilotMessages} a
          WHERE a.chat_id = copilot_messages.chat_id AND a.role = 'assistant'
            AND a.deleted_at IS NULL
            AND (coalesce(a.seq, ${LAST_SEQ}), a.created_at, a.id)
              > (${LAST_SEQ}, copilot_messages.created_at, copilot_messages.id)
            AND NOT EXISTS (
              SELECT 1 FROM ${copilotMessages} u
              WHERE u.chat_id = a.chat_id AND u.role = 'user'
                AND (coalesce(u.seq, ${LAST_SEQ}), u.created_at, u.id)
                  > (${LAST_SEQ}, copilot_messages.created_at, copilot_messages.id)
                AND (coalesce(u.seq, ${LAST_SEQ}), u.created_at, u.id)
                  < (coalesce(a.seq, ${LAST_SEQ}), a.created_at, a.id))
          ORDER BY a.seq ASC NULLS LAST, a.created_at, a.id
          LIMIT 1)
        END`
      : sql<null>`NULL`
    const newest = sort === 'newest'

    /** The caller's own questions in the window: the page and, on the first page, its total. */
    const questionFilter = [
      inArray(copilotMessages.chatId, [...chatById.keys()]),
      eq(copilotMessages.role, 'user'),
      isNull(copilotMessages.deletedAt),
      sql`${copilotMessages.content}->>'origin' IS NULL`,
      /**
       * Inbox email turns run for their sender as the workspace owner; neither they nor their
       * forked copies are the caller's own questions, but what the caller types afterwards is.
       */
      sql`NOT ${isInboxTurn(sql`copilot_messages.created_at`, sql`copilot_messages.message_id`)}`,
      gte(copilotMessages.createdAt, from),
      lt(copilotMessages.createdAt, to),
    ]
    /** Counted once, on the first page, from the same index range the page reads. */
    const totalQuery = after
      ? undefined
      : db
          .select({ total: sql<number>`count(*)::int` })
          .from(copilotMessages)
          .where(and(...questionFilter))

    const rowsQuery = db
      .select({
        id: copilotMessages.id,
        chatId: copilotMessages.chatId,
        createdAt: preciseTimestampText(copilotMessages.createdAt),
        question: sql<
          string | null
        >`left(${copilotMessages.content}->>'content', ${QUESTION_MAX_CHARS + 1})`,
        answer,
      })
      .from(copilotMessages)
      .where(
        and(
          ...questionFilter,
          after
            ? newest
              ? sql`(${copilotMessages.createdAt}, ${copilotMessages.id}) < (cast(${after.createdAt} as timestamp), ${after.id}::uuid)`
              : sql`(${copilotMessages.createdAt}, ${copilotMessages.id}) > (cast(${after.createdAt} as timestamp), ${after.id}::uuid)`
            : undefined
        )
      )
      .orderBy(
        ...(newest
          ? [desc(copilotMessages.createdAt), desc(copilotMessages.id)]
          : [asc(copilotMessages.createdAt), asc(copilotMessages.id)])
      )
      .limit(topK + 1)

    const [rows, counted] = await Promise.all([rowsQuery, totalQuery])
    const total = counted?.[0]?.total
    const routes = organizationRoutes(organizationId)
    const page = rows.slice(0, topK)
    const last = page[page.length - 1]
    return {
      window,
      ...(total === undefined ? {} : { total }),
      questions: page.flatMap((row) => {
        const chat = chatById.get(row.chatId)
        if (!chat) return []
        const surface: ChatHistorySurface = chat.slack
          ? 'slack'
          : chat.workspaceId || chat.mode !== 'assistant'
            ? 'agent'
            : (EXTERNAL_CHAT_SURFACES.find((started) => started === chat.startedFrom) ??
              'assistant')
        const path = chat.workspaceId
          ? `/workspace/${chat.workspaceId}/chat/${chat.id}`
          : surface === 'agent' || surface === 'slack'
            ? routes.chat(chat.id)
            : routes.searchChat(chat.id)
        const excerpt = answerExcerpt(row.answer)
        return [
          {
            timestamp: new Date(row.createdAt).toISOString(),
            question: truncateAtCodePoint(row.question ?? '', QUESTION_MAX_CHARS),
            chatId: chat.id,
            conversationUrl: new URL(path, getBaseUrl()).href,
            surface,
            ...(excerpt ? { answerExcerpt: excerpt } : {}),
          },
        ]
      }),
      ...(rows.length > topK && last
        ? { nextCursor: encodeCursor(sort, { from, to, createdAt: last.createdAt, id: last.id }) }
        : {}),
    }
  },
})
