/**
 * What Search finds in Sim itself rather than through an account someone connected. Kept apart
 * from the provider catalog, which also drives admin approvals, the Sources pages, activity and
 * expert ranking: none of those apply to a source nobody connects.
 */
export const FIRST_PARTY_SEARCH_SOURCES = {
  sim_meetings: { title: 'Sim Meetings' },
} as const

export type FirstPartySearchSourceId = keyof typeof FIRST_PARTY_SEARCH_SOURCES

export function isFirstPartySearchSource(id: string): id is FirstPartySearchSourceId {
  return Object.hasOwn(FIRST_PARTY_SEARCH_SOURCES, id)
}
