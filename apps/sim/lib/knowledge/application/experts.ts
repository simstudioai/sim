import type { z } from 'zod'
import type {
  LiveSearchAccountStatus,
  LiveSourceStatus,
  searchExpertsInputSchema,
} from '@/lib/api/contracts/mothership-assistant-tools'
import { defineAuthorizedKnowledgeUseCase } from '@/lib/knowledge/application/authorized-knowledge-use-case'
import { resolveKnowledgeOrganizationContext } from '@/lib/knowledge/application/contexts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { type RankedContributor, rankContributors } from '@/lib/knowledge/experts/rank'
import { canLookUpPeople, personFacts } from '@/lib/people/directory-lookup'
import { foldDirectoryName, resolveDirectoryIdentities } from '@/lib/people/repository'
import { connectHint } from '@/lib/sim-search/live/activity'
import { type LiveContributionItem, searchLiveKnowledge } from '@/lib/sim-search/live/application'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/** Items each account contributes to the ranking; the merge across accounts does not cut them. */
const ITEMS_PER_ACCOUNT = 50
/** Most identities of each kind (emails, names, Slack IDs) sent to one directory lookup. */
const MAX_RESOLVED_IDENTITIES = 2000
const MAX_OTHER_CONTRIBUTORS = 5

type Ranking = Omit<RankedContributor, 'key'>
type Expert = ReturnType<typeof personFacts> & Ranking
type OtherContributor = { name?: string | undefined; email?: string | undefined } & Ranking

type ExpertsInput = z.output<typeof searchExpertsInputSchema>

export interface SearchExpertsInput extends ExpertsInput {
  organizationId: string
  surface: 'mcp' | 'copilot' | 'workflow'
  resultSecretRegistry?: ResolvedSecretTraceRegistry | undefined
  signal?: AbortSignal | undefined
}

function sourceStatus(account: LiveSearchAccountStatus, organizationId: string): LiveSourceStatus {
  const { provider: source, accountId, displayName, message, retryAfterSeconds } = account
  const state: Pick<LiveSourceStatus, 'status' | 'reason' | 'connect'> =
    account.status === 'rate_limited' ||
    account.status === 'timeout' ||
    account.status === 'unavailable'
      ? { status: 'failed', reason: account.status }
      : account.status === 'reconnect'
        ? { status: 'reconnect', connect: connectHint(source, organizationId) }
        : { status: account.status }
  return {
    source,
    accountId,
    displayName,
    ...state,
    ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
    ...(message ? { message } : {}),
  }
}

/** How a contributor is matched to the directory: a folded email, else a folded name. */
type ContributorIdentity =
  | { email: string; name?: string | undefined }
  | { email?: undefined; name: string }

/** The person a contributor names: their email (directly or through their Slack ID), else their name. */
function contributorIdentity(
  contributor: LiveContributionItem['contributors'][number],
  provider: string,
  slackEmails: ReadonlyMap<string, string>
): ContributorIdentity | undefined {
  const email =
    contributor.email ??
    (provider === 'slack' && contributor.providerUserId
      ? slackEmails.get(contributor.providerUserId)
      : undefined)
  if (email) return { email, ...(contributor.name ? { name: contributor.name } : {}) }
  return contributor.name?.trim() ? { name: contributor.name } : undefined
}

function contains(value: string | null | undefined, filter: string | undefined) {
  return !filter || Boolean(value?.toLowerCase().includes(filter.toLowerCase()))
}

/**
 * `search_experts`: people ranked by what they did on items matching a topic, read live from the
 * caller's own sources, so only items the caller can open count and every expert carries links
 * to them. People resolve to the directory by email, Slack account, or an unambiguous name; a
 * caller who may not browse the directory gets the people named in the items, without profiles.
 */
export const searchExperts = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.search,
  resolveContext: ({ input }: { input: SearchExpertsInput }) =>
    resolveKnowledgeOrganizationContext(input),
  async execute({ principal, input, request }) {
    const items: LiveContributionItem[] = []
    const canBrowseDirectory = canLookUpPeople(principal, input.organizationId)
    const search = await searchLiveKnowledge.execute({
      principal,
      input: {
        surface: input.surface,
        organizationId: input.organizationId,
        query: input.query,
        topK: ITEMS_PER_ACCOUNT,
        filters: { source: input.source, startDate: input.startDate, endDate: input.endDate },
        resultSecretRegistry: input.resultSecretRegistry,
        signal: input.signal,
        onContributions: (found) => items.push(...found),
      },
      request,
    })

    const directoryOpen = await canBrowseDirectory
    const named = { emails: new Set<string>(), names: new Set<string>(), slack: new Set<string>() }
    for (const item of items)
      for (const contributor of item.contributors) {
        if (contributor.email) named.emails.add(contributor.email)
        else if (item.provider === 'slack' && contributor.providerUserId)
          named.slack.add(contributor.providerUserId)
        // A Slack ID may not resolve to an email, so its name stays a fallback.
        if (contributor.name && (!contributor.email || item.provider === 'slack'))
          named.names.add(foldDirectoryName(contributor.name))
      }
    const cap = (values: Set<string>) => [...values].slice(0, MAX_RESOLVED_IDENTITIES)
    const directory = directoryOpen
      ? await resolveDirectoryIdentities(input.organizationId, {
          emails: cap(named.emails),
          names: cap(named.names),
          slackUserIds: cap(named.slack),
        })
      : undefined
    const slackEmails = directory?.slackEmails ?? new Map<string, string>()
    const identities = new Map<string, ContributorIdentity>()
    const ranked = rankContributors(items, (contributor, provider) => {
      const identity = contributorIdentity(contributor, provider, slackEmails)
      if (!identity) return undefined
      const key =
        identity.email !== undefined
          ? `email:${identity.email}`
          : `name:${foldDirectoryName(identity.name)}`
      if (!identities.has(key)) identities.set(key, identity)
      return key
    })

    const experts: Expert[] = []
    const others: OtherContributor[] = []
    const seen = new Set<string>()
    for (const { key, ...ranking } of ranked) {
      const identity = identities.get(key)
      const person = !identity
        ? undefined
        : identity.email !== undefined
          ? directory?.byEmail.get(identity.email)
          : directory?.byName.get(foldDirectoryName(identity.name))
      if (person) {
        if (seen.has(person.memberId)) continue
        seen.add(person.memberId)
        if (
          !contains(person.department, input.department) ||
          !contains(person.location, input.location)
        )
          continue
        if (experts.length < input.topK) experts.push({ ...personFacts(person), ...ranking })
      } else if (!input.department && !input.location && others.length < MAX_OTHER_CONTRIBUTORS) {
        others.push({ ...identity, ...ranking })
      }
    }

    const notes: string[] = []
    if (!directoryOpen)
      notes.push(
        'The People directory is not available to you here, so experts are named as their sources name them, without profiles.'
      )
    if (!experts.length && !others.length)
      notes.push(
        search.live?.accounts.length
          ? 'No one in the items you can read worked on this topic. Try a broader topic, another source, or a wider window.'
          : (search.live?.guidance ?? 'No connected source could be searched.')
      )
    return {
      experts,
      ...(others.length ? { otherContributors: others } : {}),
      sources: (search.live?.accounts ?? []).map((account) =>
        sourceStatus(account, input.organizationId)
      ),
      retrieval: search.retrieval.status,
      ...(notes.length ? { note: notes.join(' ') } : {}),
    }
  },
})
