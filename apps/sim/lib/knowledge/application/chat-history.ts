import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats, copilotMessages } from '@sim/db/schema'
import { truncateAtCodePoint } from '@sim/utils/string'
import { and, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { ListMyChatHistoryInput } from '@/lib/api/contracts/mothership-assistant-tools'
import { classifyTimestampCursor, preciseTimestampText } from '@/lib/api/list-query'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import { stripInteractiveCards } from '@/lib/knowledge/application/chat-citations'
import { listMyChatHistoryOperation } from '@/lib/knowledge/application/chat-operations'
import { type ConversationMode, conversationModeSelection } from '@/lib/mothership/chat/intent'
import { requireOrganizationBuildPermission } from '@/lib/mothership/chat/organization-chats'
import { isPlanModeEnabled } from '@/lib/mothership/feature-flags'
import { organizationRoutes } from '@/lib/navigation/paths'
import { listAccessibleWorkspaceRowsForUser } from '@/lib/workspaces/utils'

const DAY_MS = 86_400_000
const MAX_WINDOW_DAYS = 92
const DEFAULT_TOP_K = 50
const QUESTION_MAX_CHARS = 2_000
const ANSWER_EXCERPT_MAX_CHARS = 600
/** Orders a message without a transcript `seq` after every numbered one, as transcripts read. */
const LAST_SEQ = sql.raw('2147483647')

type ChatHistorySurface = 'assistant' | 'agent' | 'slack'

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

interface ChatHistoryPage {
  questions: ChatHistoryQuestion[]
  nextCursor?: string
}

/** A position in the caller's questions: the stored time at full precision and the message id. */
const cursorSchema = z.tuple([
  z.string().refine((value) => classifyTimestampCursor(value) === 'precise'),
  z.string().uuid(),
])

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify([createdAt, id])).toString('base64url')
}

function decodeCursor(cursor: string): [string, string] {
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(cursor, 'base64url').toString()))
    if (parsed.success) return parsed.data
  } catch {}
  throw new OrchestrationError('validation', 'cursor is not a nextCursor from this tool')
}

function resolveWindow(input: ListMyChatHistoryInput): { from: Date; to: Date } {
  const from = new Date(input.startDate)
  const now = new Date()
  /** Nothing was asked after now, so a later end only widens the read. */
  const to = input.endDate && new Date(input.endDate) < now ? new Date(input.endDate) : now
  if (to <= from) throw new OrchestrationError('validation', 'endDate must be after startDate')
  if (to.getTime() - from.getTime() > MAX_WINDOW_DAYS * DAY_MS)
    throw new OrchestrationError(
      'validation',
      `The window is at most ${MAX_WINDOW_DAYS} days; page through a longer period in parts`
    )
  return { from, to }
}

/** Answer text as a reader sees it: no interactive cards, citation tags or runs of whitespace. */
function answerExcerpt(content: string | null): string | undefined {
  if (!content) return undefined
  const text = stripInteractiveCards(content)
    .replace(/<source>[\s\S]*?<\/source>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text ? truncateAtCodePoint(text, ANSWER_EXCERPT_MAX_CHARS) : undefined
}

/**
 * The caller's own questions to Sim in this organization, oldest first: Assistant and agent chats
 * in the organization (including those asked through the Slack app and Search MCP `chat`), and
 * home chats in the organization's workspaces the caller can still open. Deleted conversations and
 * messages, automated task and job turns, workflow copilot chats and benchmark runs are left out.
 * The caller is always the authenticated person; no input names anyone else.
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
    const userId = requirePrincipalSubjectUserId(principal)
    const { organizationId } = context
    await requireOrganizationSearchAvailable(organizationId)
    const { from, to } = resolveWindow(input)
    const topK = input.topK ?? DEFAULT_TOP_K
    const after = input.cursor ? decodeCursor(input.cursor) : undefined

    const workspaceIds = (
      await listAccessibleWorkspaceRowsForUser(userId, 'active', organizationId)
    )
      .filter(({ workspace }) => workspace.organizationId === organizationId)
      .map(({ workspace }) => workspace.id)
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
            workspaceIds.length
              ? and(
                  inArray(copilotChats.workspaceId, workspaceIds),
                  inArray(conversationModeSelection, workspaceModes)
                )
              : undefined
          ),
          isNull(copilotChats.deletedAt),
          sql`${copilotChats.config}->'benchmark' IS NULL`
        )
      )
    if (!chats.length) return { questions: [] }
    const chatById = new Map(chats.map((chat) => [chat.id, chat]))

    /**
     * The first reply to this question, never one that answers a later question in the chat (a
     * deleted question still ends its turn), in
     * transcript order (`seq`, then time and id): a turn's question and reply can share a
     * timestamp. The outer row is named in full: a single-table select leaves its own columns
     * unqualified, which inside these subqueries would resolve to the inner rows.
     */
    const answer = input.includeAnswers
      ? sql<string | null>`(
          SELECT coalesce(a.display_content, a.content)->>'content'
          FROM ${copilotMessages} a
          WHERE a.chat_id = copilot_messages.chat_id AND a.role = 'assistant'
            AND a.deleted_at IS NULL
            AND (coalesce(a.seq, ${LAST_SEQ}), a.created_at, a.id)
              > (coalesce(copilot_messages.seq, ${LAST_SEQ}), copilot_messages.created_at, copilot_messages.id)
            AND NOT EXISTS (
              SELECT 1 FROM ${copilotMessages} u
              WHERE u.chat_id = a.chat_id AND u.role = 'user'
                AND (coalesce(u.seq, ${LAST_SEQ}), u.created_at, u.id)
                  > (coalesce(copilot_messages.seq, ${LAST_SEQ}), copilot_messages.created_at, copilot_messages.id)
                AND (coalesce(u.seq, ${LAST_SEQ}), u.created_at, u.id)
                  < (coalesce(a.seq, ${LAST_SEQ}), a.created_at, a.id))
          ORDER BY a.seq ASC NULLS LAST, a.created_at, a.id
          LIMIT 1)`
      : sql<null>`NULL`

    const rows = await db
      .select({
        id: copilotMessages.id,
        chatId: copilotMessages.chatId,
        createdAt: preciseTimestampText(copilotMessages.createdAt),
        question: sql<string | null>`${copilotMessages.content}->>'content'`,
        answer,
      })
      .from(copilotMessages)
      .where(
        and(
          inArray(copilotMessages.chatId, [...chatById.keys()]),
          eq(copilotMessages.role, 'user'),
          isNull(copilotMessages.deletedAt),
          sql`${copilotMessages.content}->>'origin' IS NULL`,
          gte(copilotMessages.createdAt, from),
          lt(copilotMessages.createdAt, to),
          after
            ? sql`(${copilotMessages.createdAt}, ${copilotMessages.id}) > (cast(${after[0]} as timestamp), ${after[1]}::uuid)`
            : undefined
        )
      )
      .orderBy(copilotMessages.createdAt, copilotMessages.id)
      .limit(topK + 1)

    const routes = organizationRoutes(organizationId)
    const page = rows.slice(0, topK)
    const last = page[page.length - 1]
    return {
      questions: page.flatMap((row) => {
        const chat = chatById.get(row.chatId)
        if (!chat) return []
        const surface: ChatHistorySurface = chat.slack
          ? 'slack'
          : chat.workspaceId || chat.mode !== 'assistant'
            ? 'agent'
            : 'assistant'
        const path = chat.workspaceId
          ? `/workspace/${chat.workspaceId}/chat/${chat.id}`
          : surface === 'assistant'
            ? routes.searchChat(chat.id)
            : routes.chat(chat.id)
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
      ...(rows.length > topK && last ? { nextCursor: encodeCursor(last.createdAt, last.id) } : {}),
    }
  },
})
