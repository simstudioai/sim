import type { OrganizationDelegatedPrincipal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { truncateAtCodePoint } from '@sim/utils/string'
import { createConcurrencyLimit, waitWithAbort } from '@/lib/core/utils/concurrency'
import type { TermEvidence } from '@/lib/meetings/summary/evidence'
import type { SummarySource } from '@/lib/meetings/summary/store'
import { searchLiveKnowledge } from '@/lib/sim-search/live/application'

const logger = createLogger('MeetingSummaryTerms')

const CONCURRENT_SEARCHES = 5
const RESULTS_PER_TERM = 3
const SNIPPET_MAX_CHARS = 300
const LOOK_UP_TIMEOUT_MS = 30_000
const DELEGATION_TTL_MS = 60_000

/** Leave to search as the meeting's owner, whose membership the search checks again. */
function ownerPrincipal(source: SummarySource): OrganizationDelegatedPrincipal {
  const issuedAt = new Date()
  return {
    kind: 'organization_delegated',
    serviceId: 'meetings',
    organizationId: source.organizationId,
    subjectUserId: source.ownerUserId,
    delegationId: generateId(),
    audience: 'sim:knowledge',
    issuedAt,
    expiresAt: new Date(issuedAt.getTime() + DELEGATION_TTL_MS),
    resourceScope: { meetingId: source.id },
  }
}

/** What the owner's sources say about each term. One whose search fails or runs late has nothing. */
export async function lookUpTerms(
  source: SummarySource,
  terms: string[],
  stop: AbortSignal
): Promise<TermEvidence[]> {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(LOOK_UP_TIMEOUT_MS)])
  const search = createConcurrencyLimit(CONCURRENT_SEARCHES)
  return Promise.all(
    terms.map(async (term) => {
      try {
        const found = await search(() => {
          signal.throwIfAborted()
          return waitWithAbort(
            searchLiveKnowledge.execute({
              principal: ownerPrincipal(source),
              input: {
                organizationId: source.organizationId,
                query: term,
                topK: RESULTS_PER_TERM,
                signal,
              },
            }),
            signal
          )
        })
        return {
          term,
          results: found.results.map(({ documentName, content }) => ({
            title: documentName ?? '',
            snippet: truncateAtCodePoint(content, SNIPPET_MAX_CHARS),
          })),
        }
      } catch (error) {
        logger.warn('Could not look up a meeting term', {
          meetingId: source.id,
          error: getErrorMessage(error),
        })
        return { term, results: [] }
      }
    })
  )
}
