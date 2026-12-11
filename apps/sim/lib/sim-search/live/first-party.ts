import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { ResourceOwner } from '@/lib/core/resource-scope'
import { waitWithAbort } from '@/lib/core/utils/concurrency'
import { loadChatPolicy } from '@/lib/mothership/chat/policy'
import type { LiveReference } from '@/lib/mothership/generated/chat-policy'
import type { FirstPartySearchSourceId } from '@/lib/sim-search/live/first-party-catalog'
import { meetingsSource } from '@/lib/sim-search/live/first-party-meetings'
import type { FirstPartyReference } from '@/lib/sim-search/live/reference'
import type { NativeDocument } from '@/lib/sim-search/live/types'

const logger = createLogger('FirstPartySearch')

/** The person a search is for, once it is certain that only they see what it finds. */
export interface FirstPartyReader {
  userId: string
  organizationId: string
  /** What the chat asking is about: its record is already in front of it. */
  inView: readonly LiveReference[]
}

export interface FirstPartyQuery {
  query: string
  limit: number
  filters?: WorkspaceSearchFilters | undefined
  involving?: string | undefined
  timeoutMs: number
}

/** A document Sim holds, with the place in it that matched. */
type FirstPartyDocument = NativeDocument & { position?: number | undefined }

export interface FirstPartySource {
  id: FirstPartySearchSourceId
  /** How to read what this source returns, for a search that returned some of it. */
  guidance: string
  isAvailable(reader: FirstPartyReader): Promise<boolean>
  search(reader: FirstPartyReader, query: FirstPartyQuery): Promise<FirstPartyDocument[]>
  /** Rechecks access. */
  read(reader: FirstPartyReader, reference: FirstPartyReference): Promise<NativeDocument>
}

const SOURCES: readonly FirstPartySource[] = [meetingsSource]

/** A first-party search gets this long, whatever the connected accounts take. */
const SEARCH_TIMEOUT_MS = 2_500

/**
 * The person a search acts for, or null when it may find nothing of theirs: a workflow runs as
 * its deployer, a Slack conversation is answered where others read it, and a benchmark runs as
 * someone else. Decided by the principal and its chat, never by what the caller says it is.
 */
export async function firstPartyReader(
  principal: Principal,
  owner: ResourceOwner
): Promise<FirstPartyReader | null> {
  const { organizationId } = owner
  const userId = resolvePrincipalSubjectUserId(principal)
  if (!organizationId || !userId) return null
  switch (principal.kind) {
    case 'session':
    case 'personal_api_key':
    case 'oauth_access_token':
      return { userId, organizationId, inView: [] }
    case 'organization_delegated': {
      if (principal.serviceId !== 'copilot') return null
      const { chatId } = principal.resourceScope
      if (!(await isPrivateChat(chatId, userId, organizationId))) return null
      const policy = await loadChatPolicy(chatId)
      return { userId, organizationId, inView: policy?.references ?? [] }
    }
    default:
      return null
  }
}

/** Whether the person's own chat is answered only to them, in Sim. */
async function isPrivateChat(chatId: string, userId: string, organizationId: string) {
  const [chat] = await db
    .select({ id: copilotChats.id })
    .from(copilotChats)
    .where(
      and(
        eq(copilotChats.id, chatId),
        eq(copilotChats.userId, userId),
        eq(copilotChats.organizationId, organizationId),
        isNull(copilotChats.deletedAt),
        isNull(copilotChats.externalConversationKey),
        sql`${copilotChats.config}->'benchmark' IS NULL`
      )
    )
    .limit(1)
  return Boolean(chat)
}

interface FirstPartySearchResult {
  /** Sources that were asked, whether or not they answered. */
  searched: FirstPartySearchSourceId[]
  documents: { source: FirstPartySearchSourceId; document: FirstPartyDocument }[]
  guidance: string[]
  failed: FirstPartySearchSourceId[]
}

/** Searches every available source, or the one the filters name. A source that fails only adds nothing. */
export async function searchFirstParty(
  reader: FirstPartyReader | null,
  query: Omit<FirstPartyQuery, 'timeoutMs'>,
  signal: AbortSignal
): Promise<FirstPartySearchResult> {
  const result: FirstPartySearchResult = {
    searched: [],
    documents: [],
    guidance: [],
    failed: [],
  }
  if (!reader) return result
  const named = query.filters?.source
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)])
  await Promise.all(
    SOURCES.filter(({ id }) => !named || named === id).map(async (source) => {
      try {
        if (!(await waitWithAbort(source.isAvailable(reader), deadline))) return
        result.searched.push(source.id)
        const found = await waitWithAbort(
          source.search(reader, { ...query, timeoutMs: SEARCH_TIMEOUT_MS }),
          deadline
        )
        result.documents.push(...found.map((document) => ({ source: source.id, document })))
        if (found.length) result.guidance.push(source.guidance)
      } catch (error) {
        signal.throwIfAborted()
        logger.warn('First-party search failed', {
          source: source.id,
          error: getErrorMessage(error),
        })
        result.failed.push(source.id)
      }
    })
  )
  return result
}

/** The document a reference names, as the person may read it now. */
export async function readFirstParty(
  reader: FirstPartyReader | null,
  reference: FirstPartyReference
): Promise<NativeDocument> {
  const source = SOURCES.find(({ id }) => id === reference.source)
  if (!reader || !source || !(await source.isAvailable(reader)))
    throw new OrchestrationError('not_found', 'Document not found')
  return source.read(reader, reference)
}
