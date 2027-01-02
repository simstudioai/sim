/**
 * The drafts-store key of one organization Home surface for one person: a chat's ID, `home`,
 * `search-assistant`, `search`, or a Search query's draft under {@link SEARCH_QUERY_DRAFT_SURFACE}.
 */
export function organizationDraftKey(userId: string, organizationId: string, surface: string) {
  return `${userId}:organization:${organizationId}:${surface}`
}

/** The surface prefix of the Search drafts kept per committed query, followed by the encoded query. */
export const SEARCH_QUERY_DRAFT_SURFACE = 'search:query:'
