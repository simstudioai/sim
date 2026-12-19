/** Most grants one organization may hold, which bounds every per-person grant read. */
export const MAX_ACCESS_GRANTS_PER_ORGANIZATION = 200
/** Most items one grant may hold, prerequisites included. */
export const MAX_ACCESS_GRANT_ITEMS = 100
/** Most workspaces one grant may name. */
export const MAX_ACCESS_GRANT_WORKSPACES = 100
/** Most people one call may add to a grant. */
export const MAX_ACCESS_GRANT_MEMBERS_PER_CALL = 1000
/** Most people a grant read lists by hand; the count is always exact. */
export const MAX_LISTED_ACCESS_GRANT_MEMBERS = 500
/** Longest grant name. */
export const ACCESS_GRANT_NAME_MAX_LENGTH = 100
