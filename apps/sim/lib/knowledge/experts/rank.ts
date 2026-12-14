import type { LiveContributionItem } from '@/lib/sim-search/live/application'
import type { LiveContributionRole } from '@/lib/sim-search/live/types'

/** How much each kind of contribution says about expertise. */
const ROLE_WEIGHT: Record<LiveContributionRole, number> = {
  author: 1,
  assignee: 1,
  owner: 0.8,
  reviewer: 0.6,
  reporter: 0.5,
  editor: 0.5,
  organizer: 0.5,
  /** Posting or uploading a file says little about knowing its subject. */
  sharer: 0.15,
}
/** A chat message says less than a ticket, page or change a person carried. */
const SOURCE_WEIGHT: Record<string, number> = { slack: 0.3 }
/** Chat items a person may score per source, so a talkative person does not outrank a builder. */
const CHAT_ITEMS_PER_SOURCE = 5
const RECENCY_HALF_LIFE_DAYS = 180
const RECENCY_FLOOR = 0.1
const UNDATED_RECENCY = 0.5
const SOURCE_DIVERSITY_BONUS = 0.15
const MAX_EVIDENCE = 5
/** Ranks within a source's results that halve an item's weight; its first result counts fully. */
const RANK_HALVING = 10

interface Evidence {
  documentId: string
  title: string | null
  citationUrl: string | null
  source: string
  role: LiveContributionRole
  date: string | null
}

export interface RankedContributor {
  key: string
  score: number
  contributions: { source: string; role: LiveContributionRole; count: number }[]
  evidence: Evidence[]
}

interface Tally {
  score: number
  sources: Set<string>
  chatItems: Map<string, number>
  roles: Map<string, { source: string; role: LiveContributionRole; count: number }>
  evidence: (Evidence & { weight: number })[]
}

function recency(date: string | null, now: number): number {
  const at = date ? Date.parse(date) : Number.NaN
  if (!Number.isFinite(at)) return UNDATED_RECENCY
  const ageDays = Math.max(0, now - at) / 86_400_000
  return Math.max(RECENCY_FLOOR, 0.5 ** (ageDays / RECENCY_HALF_LIFE_DAYS))
}

/**
 * Scores each person on the items they contributed to: an item counts once per person, by their
 * strongest role on it, weighted by its source, how recent it is, and how high its source ranked
 * it for the topic. People who contributed through several sources gain a little. `keyOf` maps a
 * contributor to one person, or `undefined` to skip them.
 */
export function rankContributors(
  items: readonly LiveContributionItem[],
  keyOf: (
    contributor: LiveContributionItem['contributors'][number],
    provider: string
  ) => string | undefined,
  now = Date.now()
): RankedContributor[] {
  const people = new Map<string, Tally>()
  /** Two connected accounts can return the same item, at the same link; its work counts once. */
  const counted = new Set<string>()
  for (const item of items) {
    const itemKey = `${item.provider}\n${item.result.sourceUrl ?? item.result.documentId}`
    if (counted.has(itemKey)) continue
    counted.add(itemKey)
    const strongest = new Map<string, LiveContributionRole>()
    for (const contributor of item.contributors) {
      const key = keyOf(contributor, item.provider)
      if (!key) continue
      const held = strongest.get(key)
      if (!held || ROLE_WEIGHT[contributor.role] > ROLE_WEIGHT[held])
        strongest.set(key, contributor.role)
    }
    const date = item.result.sourceDate ?? item.result.sourceModifiedAt ?? null
    for (const [key, role] of strongest) {
      const person: Tally = people.get(key) ?? {
        score: 0,
        sources: new Set<string>(),
        chatItems: new Map<string, number>(),
        roles: new Map(),
        evidence: [],
      }
      people.set(key, person)
      // A shared file is weighted as one already, so it is neither a chat message nor capped as one.
      const sourceWeight = role === 'sharer' ? undefined : SOURCE_WEIGHT[item.provider]
      if (sourceWeight !== undefined) {
        const counted = person.chatItems.get(item.provider) ?? 0
        if (counted >= CHAT_ITEMS_PER_SOURCE) continue
        person.chatItems.set(item.provider, counted + 1)
      }
      const weight =
        ROLE_WEIGHT[role] *
        (sourceWeight ?? 1) *
        recency(date, now) *
        (1 / (1 + (item.rank - 1) / RANK_HALVING))
      person.score += weight
      person.sources.add(item.provider)
      const roleKey = `${item.provider}:${role}`
      const tally = person.roles.get(roleKey)
      if (tally) tally.count++
      else person.roles.set(roleKey, { source: item.provider, role, count: 1 })
      person.evidence.push({
        documentId: item.result.documentId,
        title: item.result.documentName,
        citationUrl: item.result.sourceUrl ?? item.result.sourceContainerUrl ?? null,
        source: item.provider,
        role,
        date,
        weight,
      })
    }
  }
  const ranked = [...people.entries()].map(([key, person]) => ({
    key,
    score: person.score * (1 + SOURCE_DIVERSITY_BONUS * (person.sources.size - 1)),
    contributions: [...person.roles.values()],
    evidence: person.evidence
      .sort((a, b) => b.weight - a.weight)
      .slice(0, MAX_EVIDENCE)
      .map(({ weight: _weight, ...evidence }) => evidence),
  }))
  ranked.sort((a, b) => b.score - a.score)
  const top = ranked[0]?.score ?? 0
  return ranked.map((person) => ({
    ...person,
    score: top > 0 ? Math.round((person.score / top) * 100) : 0,
  }))
}
