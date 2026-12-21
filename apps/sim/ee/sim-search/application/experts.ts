import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { normalizeEmail } from '@sim/utils/string'
import type { z } from 'zod'
import type {
  LiveSearchAccountStatus,
  LiveSourceStatus,
  searchExpertsInputSchema,
} from '@/lib/api/contracts/mothership-assistant-tools'
import { admitContent } from '@/lib/core/application'
import { defineAuthorizedKnowledgeUseCase } from '@/lib/knowledge/application/authorized-knowledge-use-case'
import { resolveKnowledgeOrganizationContext } from '@/lib/knowledge/application/contexts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { listLiveAccounts } from '@/lib/knowledge/live/accounts'
import {
  connectHint,
  type LiveContributionItem,
  liveCoverage,
  notConnectedSources,
  searchLiveKnowledge,
} from '@/lib/knowledge/live/application'
import { safeContent } from '@/lib/knowledge/live/candidates'
import { listOrganizationSearchApprovals } from '@/lib/knowledge/search/integration-policy'
import type { MemberActivitySurface } from '@/lib/organizations/member-activity/record'
import { canLookUpPeople, personFacts } from '@/lib/people/directory-lookup'
import { type DirectoryIdentity, resolveDirectoryIdentities } from '@/lib/people/repository'
import { getUserEmailById } from '@/lib/users/queries'
import { rankContributors, type RankedContributor } from '@/ee/sim-search/lib/experts/rank'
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
  /** The person's use its live search counts toward; see live search. */
  activitySurface?: MemberActivitySurface | undefined
  resultSecretRegistry?: ResolvedSecretTraceRegistry | undefined
  signal?: AbortSignal | undefined
  /** Admits the provider searches about to be made, one per account; see live search. */
  admitReads?: ((accounts: number) => Promise<void>) | undefined
}

function sourceStatus(account: LiveSearchAccountStatus, organizationId: string): LiveSourceStatus {
  const { provider: source, accountId, displayName, message, retryAfterSeconds } = account
  const state: Pick<LiveSourceStatus, 'status' | 'reason' | 'connect'> =
    account.status === 'rate_limited' ||
    account.status === 'timeout' ||
    account.status === 'unavailable'
      ? { status: 'failed', reason: account.status }
      : account.status === 'reconnect'
        ? { status: 'reconnect', connect: connectHint(source, { organizationId }) }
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

/**
 * Who a contributor is shown as: a verified email from the source's own account, else only the
 * name the source shows. A name is free text anyone can set, such as a commit's author, so it
 * never resolves to a directory person.
 */
type ContributorIdentity =
  { email: string; name?: string | undefined } | { email?: undefined; name: string }

/**
 * The email that resolves a contributor to a directory person: the caller's, when their own
 * connected account names them; else the source's email, directly or through the organization's
 * Slack identity.
 */
function contributorLookupEmail(
  contributor: LiveContributionItem['contributors'][number],
  provider: string,
  slackEmails: ReadonlyMap<string, string>,
  callerEmail: string
): string | undefined {
  if (contributor.self) return callerEmail
  if (contributor.email) return contributor.email
  return provider === 'slack' && contributor.providerUserId
    ? slackEmails.get(contributor.providerUserId)
    : undefined
}

/**
 * How a contributor no directory person matched is shown. An email learned only through the
 * Slack identity is never shown: Slack admins can hide member emails, so it is for lookup alone.
 */
function contributorIdentity(
  contributor: LiveContributionItem['contributors'][number],
  callerEmail: string
): ContributorIdentity | undefined {
  const email = contributor.self ? callerEmail : contributor.email
  if (email) return { email, ...(contributor.name ? { name: contributor.name } : {}) }
  return contributor.name?.trim() ? { name: contributor.name } : undefined
}

/** A profile's text as the caller may see it: a run's secrets in the directory are projected out. */
function safeProfile<T extends Record<string, unknown>>(
  profile: T,
  registry: ResolvedSecretTraceRegistry | undefined
): T {
  return Object.fromEntries(
    Object.entries(profile).map(([field, value]) => [
      field,
      typeof value === 'string' ? safeContent(value, registry) : value,
    ])
  ) as T
}

function contains(value: string | null | undefined, filter: string | undefined) {
  return !filter || Boolean(value?.toLowerCase().includes(filter.toLowerCase()))
}

/**
 * `search_experts`: people ranked by what they did on items matching a topic, read live from the
 * caller's own sources, so only items the caller can open count and every expert carries links
 * to them. People resolve to the directory only by a verified email or the organization's own
 * Slack identity; anyone named only by a name stays an outside contributor. A caller who may not
 * browse the directory gets the people named in the items, without profiles.
 */
export const searchExperts = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.search,
  resolveContext: ({ input }: { input: SearchExpertsInput }) =>
    resolveKnowledgeOrganizationContext(input),
  async execute({ principal, input, request }) {
    // actorless-unsupported: experts come from the person's own connected sources; a workflow run without a person is refused before it gets an organization principal.
    const userId = requirePrincipalSubjectUserId(principal)
    /**
     * Accounted up front, as live search is: the evidence carries no stored provenance and is
     * projected through the result registry, and directory profiles are read under People's rules.
     */
    await admitContent(principal, [])
    const items: LiveContributionItem[] = []
    const canBrowseDirectory = canLookUpPeople(principal, input.organizationId)
    const [search, approvals, connected, callerEmail] = await Promise.all([
      searchLiveKnowledge.execute({
        principal,
        input: {
          surface: input.surface,
          activitySurface: input.activitySurface,
          organizationId: input.organizationId,
          query: input.query,
          topK: ITEMS_PER_ACCOUNT,
          filters: { source: input.source, startDate: input.startDate, endDate: input.endDate },
          resultSecretRegistry: input.resultSecretRegistry,
          signal: input.signal,
          onContributions: (found) => items.push(...found),
          /** Ranking already reads each account's top items, so there is no "search it alone" advice. */
          rankedByAccount: true,
          admitReads: input.admitReads,
        },
        request,
      }),
      listOrganizationSearchApprovals(input.organizationId),
      listLiveAccounts({ organizationId: input.organizationId }, userId),
      getUserEmailById(userId).then(normalizeEmail),
    ])

    const directoryOpen = await canBrowseDirectory
    const named = { emails: new Set([callerEmail]), slack: new Set<string>() }
    for (const item of items)
      for (const contributor of item.contributors) {
        if (contributor.email) named.emails.add(contributor.email)
        else if (item.provider === 'slack' && contributor.providerUserId)
          named.slack.add(contributor.providerUserId)
      }
    const cap = (values: Set<string>) => [...values].slice(0, MAX_RESOLVED_IDENTITIES)
    const directory = directoryOpen
      ? await resolveDirectoryIdentities(input.organizationId, {
          emails: cap(named.emails),
          slackUserIds: cap(named.slack),
        })
      : undefined
    const slackEmails = directory?.slackEmails ?? new Map<string, string>()
    const people = new Map<string, DirectoryIdentity>()
    const identities = new Map<string, ContributorIdentity>()
    /** One key per directory person, however each source names them, so their work adds up. */
    const ranked = rankContributors(items, (contributor, provider) => {
      const lookupEmail = contributorLookupEmail(contributor, provider, slackEmails, callerEmail)
      const person = lookupEmail ? directory?.byEmail.get(lookupEmail) : undefined
      if (person) {
        const key = `person:${person.memberId}`
        people.set(key, person)
        return key
      }
      const identity = contributorIdentity(contributor, callerEmail)
      if (!identity) return undefined
      const key =
        identity.email !== undefined
          ? `email:${identity.email}`
          : `name:${identity.name.trim().toLowerCase()}`
      if (!identities.has(key)) identities.set(key, identity)
      return key
    })

    const filtered = Boolean(input.department || input.location)
    const experts: Expert[] = []
    const others: OtherContributor[] = []
    for (const { key, ...ranking } of ranked) {
      const person = people.get(key)
      if (person) {
        if (
          experts.length < input.topK &&
          contains(person.department, input.department) &&
          contains(person.location, input.location)
        )
          experts.push({
            ...safeProfile(personFacts(person), input.resultSecretRegistry),
            ...ranking,
          })
      } else if ((!filtered || !directoryOpen) && others.length < MAX_OTHER_CONTRIBUTORS) {
        others.push({
          ...safeProfile(identities.get(key) ?? {}, input.resultSecretRegistry),
          ...ranking,
        })
      }
    }

    const notes: string[] = []
    if (!directoryOpen)
      notes.push(
        filtered
          ? 'The People directory is not available to you here, so experts are named as their sources name them, without profiles, and the department and location filters were not applied.'
          : 'The People directory is not available to you here, so experts are named as their sources name them, without profiles.'
      )
    if (!experts.length && !others.length)
      notes.push(
        ranked.length
          ? 'People worked on this topic, but no one in the directory matches the department or location filter.'
          : search.live?.accounts.length
            ? 'No one in the items you can read worked on this topic. Try a broader topic, another source, or a wider window.'
            : (search.live?.guidance ?? 'No connected source could be searched.')
      )
    const sources = [
      ...(search.live?.accounts ?? []).map((account) =>
        sourceStatus(account, input.organizationId)
      ),
      ...notConnectedSources({
        approvals,
        /** A source the search reached is connected even if its account listing changed since. */
        connected: [...connected, ...(search.live?.accounts ?? [])],
        organizationId: input.organizationId,
        source: input.source,
      }),
    ]
    return {
      experts,
      ...(others.length ? { otherContributors: others } : {}),
      sources,
      // Partial wherever the search behind it was, such as one that reached no account at all.
      coverage:
        search.retrieval.status === 'partial' ? ('partial' as const) : liveCoverage(sources),
      ...(notes.length ? { note: notes.join(' ') } : {}),
    }
  },
})
