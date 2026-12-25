import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { describeError } from '@sim/utils/errors'
import { stripTrailingSlashes, truncateAtCodePoint } from '@sim/utils/string'
import { z } from 'zod'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { requireOrganizationSubjectMembership } from '@/lib/core/application/organization-authorization'
import { env } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import { uuidV5 } from '@/lib/core/utils/uuid-v5'
import type { DbTransaction } from '@/lib/db/types'
import type { GleanRemoteKind, RemoteAnswer } from '@/lib/glean/import/kinds'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import type { GleanItem, GleanMemoryItem } from '@/lib/glean/types'
import {
  type MemoryImportInput,
  MemoryImportRefusal,
  MemoryImportResult,
} from '@/lib/mothership/generated/memory-import'
import { isMemoryEraseOutstanding } from '@/lib/mothership/memories/outstanding-erase'
import { mothershipRequestHeaders } from '@/lib/mothership/request/headers'
import { fetchWorker } from '@/lib/mothership/request/worker/fetch'
import { getMothershipBaseURL } from '@/lib/mothership/server/agent-url'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'

const logger = createLogger('GleanMemoryStore')

/** Where the IDs of imported memories come from. Changing it would make every one a new memory. */
const RECORD_NAMESPACE = '5f3c1d0e-8a44-4c56-9d7a-3f0b6a1e2c97'

const DETAIL_MAX_LENGTH = 480

const refusalSchema = z.object({ code: MemoryImportRefusal.optional().catch(undefined) })
const issuesSchema = z.object({ issues: z.array(z.string()).min(1) })

/** The same on every call about a memory, or the worker takes it for someone else's. */
const sourceOf = (externalId: string) => ({
  connector: 'glean',
  document: sha256Hex(externalId),
})

function coverageOf({ savedBy, isLearned }: GleanMemoryItem): string {
  if (savedBy) return `Saved by ${savedBy} through Glean.`
  return isLearned ? 'Learned by Glean.' : 'Saved by the person in Glean.'
}

function documentOf(memory: GleanMemoryItem) {
  const { name, text, savedBy, isLearned, entryId, updatedAt } = memory
  return {
    // Never cut here: the worker cuts it once it is masked, and titles a memory that has none.
    title: name ?? undefined,
    kind: 'memory',
    // What Glean or another tool concluded is no statement of the person's.
    status: savedBy || isLearned ? ('inference' as const) : ('assertion' as const),
    summary: '',
    content: text,
    sources: [
      {
        reference: `glean:${entryId}`,
        observedAt: (updatedAt ?? new Date()).toISOString(),
        coverage: coverageOf(memory),
      },
    ],
  }
}

async function answerOf(response: Response): Promise<RemoteAnswer> {
  const body: unknown = await response.json().catch(() => null)
  if (response.ok) {
    const { data } = MemoryImportResult.safeParse(body)
    const revision = data?.revision?.toString()
    switch (data?.outcome) {
      case 'saved':
      case 'unchanged':
      case 'kept_sim_version':
        if (!revision) return { outcome: 'unanswered' }
        return { outcome: data.outcome === 'kept_sim_version' ? 'kept' : 'saved', revision }
      case 'removed':
      case 'deleted':
        return { outcome: data.outcome }
      case 'off':
        return { outcome: 'refused', reason: 'memory_off' }
      default:
        return { outcome: 'unanswered' }
    }
  }
  const { code } = refusalSchema.safeParse(body).data ?? {}
  if (response.status === 503) {
    if (code === 'memory_erased') return { outcome: 'refused', reason: 'memory_erasing' }
    if (code === 'memory_contended') return { outcome: 'refused', reason: 'memory_unavailable' }
    return { outcome: 'unanswered' }
  }
  if (response.status >= 500) return { outcome: 'unanswered' }
  // The worker predates this endpoint.
  if (response.status === 404) return { outcome: 'refused', reason: 'memory_off' }
  if (response.status === 400) {
    const issues = issuesSchema.safeParse(body).data?.issues.join(', ')
    const detail = issues ?? code ?? 'The memory was refused'
    return { outcome: 'rejected', detail: truncateAtCodePoint(detail, DETAIL_MAX_LENGTH) }
  }
  return { outcome: 'refused', reason: 'memory_unavailable' }
}

async function call(
  baseUrl: string,
  request: MemoryImportInput,
  signal: AbortSignal
): Promise<RemoteAnswer> {
  const about = { action: request.action, recordId: request.recordId }
  try {
    const response = await fetchWorker(`${baseUrl}/api/memories/import`, {
      method: 'POST',
      headers: mothershipRequestHeaders(),
      body: JSON.stringify(request),
      signal,
      redirect: 'error',
    })
    const answer = await answerOf(response)
    if (!response.ok) {
      logger.warn('A memory was not taken', {
        ...about,
        status: response.status,
        outcome: answer.outcome,
      })
    }
    return answer
  } catch (error) {
    logger.warn('The memory worker did not answer', { ...about, error: describeError(error) })
    return { outcome: 'unanswered' }
  }
}

/** In the transaction that approves a call, with the membership held until it commits. */
async function refusalFor(
  tx: DbTransaction,
  person: GleanImportPerson,
  baseUrl: string
): Promise<'chat_off' | 'memory_erasing' | null> {
  const { organizationId, userId } = person
  try {
    await requireOrganizationSubjectMembership(
      /** The person's own import, continuing their request. */
      authenticatedPerson(userId),
      organizationId,
      'member',
      'copilot.use',
      undefined,
      { executor: tx, forShare: true }
    )
  } catch (error) {
    if (error instanceof ForbiddenOperationError) return 'chat_off'
    throw error
  }
  return (await isMemoryEraseOutstanding(tx, person, baseUrl)) ? 'memory_erasing' : null
}

function memoryOf(item: GleanItem): GleanMemoryItem {
  if (item.kind !== 'memory') throw new Error(`Glean returned a ${item.kind} in place of a memory`)
  return item
}

/**
 * Brings Glean memories into the person's private memory, at their own level for the organization.
 * The worker that keeps it decides what each call does, and never overwrites, brings back or removes
 * what the person changed or deleted.
 */
export const memoryKind: GleanRemoteKind = {
  kind: 'memory',
  /** A customer's own key may not write memories, so only where Sim is hosted. */
  isAvailable: async () => isHosted && Boolean(env.COPILOT_API_KEY),
  remote: {
    objectType: 'memory',
    unavailable: 'memory_unavailable',
    async connect(person) {
      const baseUrl = stripTrailingSlashes(await getMothershipBaseURL({ userId: person.userId }))
      const aboutIt = (recordId: string, externalId: string) => ({
        version: 1 as const,
        userId: person.userId,
        organizationId: person.organizationId,
        recordId,
        source: sourceOf(externalId),
      })
      return {
        refusal: (tx) => refusalFor(tx, person, baseUrl),
        recordId: (itemId, removedId) =>
          uuidV5(removedId ? `${itemId}:${removedId}` : itemId, RECORD_NAMESPACE),
        save(recordId, item, signal) {
          const memory = memoryOf(item)
          const about = aboutIt(recordId, memory.externalId)
          return call(baseUrl, { ...about, action: 'save', document: documentOf(memory) }, signal)
        },
        remove: (recordId, externalId, signal) =>
          call(baseUrl, { ...aboutIt(recordId, externalId), action: 'remove' }, signal),
      }
    },
  },
}
