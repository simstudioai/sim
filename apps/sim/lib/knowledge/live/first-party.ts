import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats, type MemberSeatClass } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isSearchOnlySeat } from '@sim/platform-authz/predicates'
import { getErrorMessage } from '@sim/utils/errors'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { ResourceOwner } from '@/lib/core/resource-scope'
import { waitWithAbort } from '@/lib/core/utils/concurrency'
import { meetingsSource } from '@/lib/knowledge/live/first-party-meetings'
import type { NativeDocument } from '@/lib/knowledge/live/types'
import type { FirstPartySearchSourceId } from '@/lib/knowledge/search/first-party-catalog'
import type { FirstPartyReference } from '@/lib/knowledge/search/live-reference'
import { conversationModeSelection } from '@/lib/mothership/chat/intent'
import { chatPolicyOf } from '@/lib/mothership/chat/policy'
import type { LiveReference } from '@/lib/mothership/generated/chat-policy'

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

/** Who is asking, as the search was authorized. */
export interface FirstPartyAsker {
  principal: Principal
  owner: ResourceOwner
  seatClass: MemberSeatClass | undefined
}

export interface FirstPartySource {
  id: FirstPartySearchSourceId
  /** Set for what Search-only access leaves out: a Search-only member has no such source. */
  requiresSeat?: true
  /** How to read what this source returns, for a search that returned some of it. */
  guidance: string
  isAvailable(organizationId: string): Promise<boolean>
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
async function firstPartyReader(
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
      const chat = await readPrivateChat(chatId, userId, organizationId)
      if (!chat) return null
      return { userId, organizationId, inView: chatPolicyOf(chat)?.references ?? [] }
    }
    default:
      return null
  }
}

/**
 * The person's own chat, if it is answered only to them, in Sim, and forgets what it read: an
 * agent's or a plan's turns save what they find to private memory, which no unsharing or purge of
 * a meeting reaches.
 */
async function readPrivateChat(chatId: string, userId: string, organizationId: string) {
  const [chat] = await db
    .select({ type: copilotChats.type, mark: sql<unknown>`${copilotChats.config}->'meeting'` })
    .from(copilotChats)
    .where(
      and(
        eq(copilotChats.id, chatId),
        eq(copilotChats.userId, userId),
        eq(copilotChats.organizationId, organizationId),
        isNull(copilotChats.deletedAt),
        isNull(copilotChats.externalConversationKey),
        sql`${conversationModeSelection} = 'assistant'`,
        sql`${copilotChats.config}->'benchmark' IS NULL`
      )
    )
    .limit(1)
  return chat
}

/**
 * Who may read a source, or null when nobody asking here may. Whether the organization has it comes
 * first, so that where it does not, looking the person up can neither fail a search nor slow it.
 */
async function readerOf(
  source: FirstPartySource,
  { principal, owner, seatClass }: FirstPartyAsker
): Promise<FirstPartyReader | null> {
  if (source.requiresSeat && isSearchOnlySeat(seatClass)) return null
  if (!owner.organizationId || !(await source.isAvailable(owner.organizationId))) return null
  return firstPartyReader(principal, owner)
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
  asker: FirstPartyAsker,
  query: Omit<FirstPartyQuery, 'timeoutMs'>,
  signal: AbortSignal
): Promise<FirstPartySearchResult> {
  const result: FirstPartySearchResult = {
    searched: [],
    documents: [],
    guidance: [],
    failed: [],
  }
  const named = query.filters?.source
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)])
  await Promise.all(
    SOURCES.filter(({ id }) => !named || named === id).map(async (source) => {
      try {
        const reader = await waitWithAbort(readerOf(source, asker), deadline)
        if (!reader) return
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

/** The sources a search for this person includes, beside their connected accounts. */
export async function availableFirstParty(
  asker: FirstPartyAsker
): Promise<FirstPartySearchSourceId[]> {
  const readers = await Promise.all(SOURCES.map((source) => readerOf(source, asker)))
  return SOURCES.flatMap(({ id }, index) => (readers[index] ? [id] : []))
}

/** The document a reference names, as the person may read it now. */
export async function readFirstParty(
  asker: FirstPartyAsker,
  reference: FirstPartyReference
): Promise<NativeDocument> {
  const source = SOURCES.find(({ id }) => id === reference.source)
  const reader = source && (await readerOf(source, asker))
  if (!reader) throw new OrchestrationError('not_found', 'Document not found')
  return source.read(reader, reference)
}
