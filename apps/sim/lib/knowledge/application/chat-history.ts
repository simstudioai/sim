import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats, copilotMessages } from '@sim/db/schema'
import { truncate } from '@sim/utils/string'
import { and, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm'
import type { ListMyChatHistoryInput } from '@/lib/api/contracts/mothership-assistant-tools'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { stripInteractiveCards } from '@/lib/knowledge/application/chat-citations'
import { listMyChatHistoryOperation } from '@/lib/knowledge/application/chat-operations'
import { conversationModeSelection } from '@/lib/mothership/chat/intent'
import { organizationRoutes } from '@/lib/navigation/paths'
import { listAccessibleWorkspaceRowsForUser } from '@/lib/workspaces/utils'

const DAY_MS = 86_400_000
const MAX_WINDOW_DAYS = 92
const DEFAULT_TOP_K = 50
const QUESTION_MAX_CHARS = 2_000
const ANSWER_EXCERPT_MAX_CHARS = 600

export type ChatHistorySurface = 'assistant' | 'agent' | 'slack'

export interface ChatHistoryQuestion {
  /** When the question was asked, as an ISO datetime in UTC. */
  timestamp: string
  question: string
  chatId: string
  conversationUrl: string
  surface: ChatHistorySurface
  /** The start of Sim's answer, when asked for and the question was answered. */
  answerExcerpt?: string
}

export interface ChatHistoryPage {
  questions: ChatHistoryQuestion[]
  nextCursor?: string
}

type ListMyChatHistoryUseCaseInput = ListMyChatHistoryInput & { organizationId: string }

/** A position in the caller's questions: the exact stored time and message id of the last row. */
function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify([createdAt, id])).toString('base64url')
}

function decodeCursor(cursor: string): [string, string] {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (
      Array.isArray(decoded) &&
      decoded.length === 2 &&
      typeof decoded[0] === 'string' &&
      !Number.isNaN(Date.parse(`${decoded[0]}Z`)) &&
      typeof decoded[1] === 'string' &&
      /^[0-9a-f-]{36}$/i.test(decoded[1])
    )
      return [decoded[0], decoded[1]]
  } catch {}
  throw new OrchestrationError('validation', 'cursor is not a nextCursor from this tool')
}

function resolveWindow(input: ListMyChatHistoryUseCaseInput): { from: Date; to: Date } {
  const from = new Date(input.startDate)
  const to = input.endDate ? new Date(input.endDate) : new Date()
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()))
    throw new OrchestrationError('validation', 'startDate and endDate must be ISO datetimes')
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
  return text ? truncate(text, ANSWER_EXCERPT_MAX_CHARS) : undefined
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
  async execute({ principal, input }): Promise<ChatHistoryPage> {
    const userId = requirePrincipalSubjectUserId(principal)
    const { organizationId } = input
    const { from, to } = resolveWindow(input)
    const topK = input.topK ?? DEFAULT_TOP_K
    const after = input.cursor ? decodeCursor(input.cursor) : undefined

    const workspaceIds = (await listAccessibleWorkspaceRowsForUser(userId, 'active'))
      .filter(({ workspace }) => workspace.organizationId === organizationId)
      .map(({ workspace }) => workspace.id)
    const owned: SQL | undefined = workspaceIds.length
      ? or(
          eq(copilotChats.organizationId, organizationId),
          inArray(copilotChats.workspaceId, workspaceIds)
        )
      : eq(copilotChats.organizationId, organizationId)

    const answer = input.includeAnswers
      ? sql<string | null>`(
          SELECT coalesce(a.display_content, a.content)->>'content'
          FROM ${copilotMessages} a
          WHERE a.chat_id = ${copilotMessages.chatId} AND a.role = 'assistant'
            AND a.deleted_at IS NULL
            AND (a.created_at, a.id) > (${copilotMessages.createdAt}, ${copilotMessages.id})
          ORDER BY a.created_at, a.id
          LIMIT 1)`
      : sql<null>`NULL`

    const rows = await db
      .select({
        id: copilotMessages.id,
        chatId: copilotMessages.chatId,
        createdAt: sql<string>`${copilotMessages.createdAt}::text`,
        question: sql<string | null>`${copilotMessages.content}->>'content'`,
        answer,
        workspaceId: copilotChats.workspaceId,
        slack: sql<boolean>`coalesce(${copilotChats.externalConversationKey} LIKE 'slack:%', false)`,
        mode: conversationModeSelection,
      })
      .from(copilotMessages)
      .innerJoin(copilotChats, eq(copilotChats.id, copilotMessages.chatId))
      .where(
        and(
          eq(copilotChats.userId, userId),
          eq(copilotChats.type, 'mothership'),
          owned,
          isNull(copilotChats.deletedAt),
          sql`${copilotChats.config}->'benchmark' IS NULL`,
          eq(copilotMessages.role, 'user'),
          isNull(copilotMessages.deletedAt),
          sql`${copilotMessages.content}->>'origin' IS NULL`,
          sql`${copilotMessages.createdAt} >= (${from.toISOString()}::timestamptz AT TIME ZONE 'UTC')`,
          sql`${copilotMessages.createdAt} < (${to.toISOString()}::timestamptz AT TIME ZONE 'UTC')`,
          after
            ? sql`(${copilotMessages.createdAt}, ${copilotMessages.id}) > (${after[0]}::timestamp, ${after[1]}::uuid)`
            : undefined
        )
      )
      .orderBy(copilotMessages.createdAt, copilotMessages.id)
      .limit(topK + 1)

    const page = rows.slice(0, topK)
    const last = page[page.length - 1]
    return {
      questions: page.map((row) => {
        const excerpt = answerExcerpt(row.answer)
        return {
          timestamp: new Date(`${row.createdAt.replace(' ', 'T')}Z`).toISOString(),
          question: truncate(row.question ?? '', QUESTION_MAX_CHARS),
          chatId: row.chatId,
          conversationUrl: new URL(
            row.workspaceId
              ? `/workspace/${row.workspaceId}/chat/${row.chatId}`
              : organizationRoutes(organizationId).chat(row.chatId),
            getBaseUrl()
          ).href,
          surface: row.slack
            ? 'slack'
            : row.workspaceId || row.mode !== 'assistant'
              ? 'agent'
              : 'assistant',
          ...(excerpt ? { answerExcerpt: excerpt } : {}),
        }
      }),
      ...(rows.length > topK && last ? { nextCursor: encodeCursor(last.createdAt, last.id) } : {}),
    }
  },
})
