export const ACCESS_REQUEST_LIST_PAGE_SIZE = 25
export const ACCESS_REQUEST_MAX_OFFSET = 1_000_000
export const ACCESS_REQUEST_MAX_SEARCH_LENGTH = 200
export const ACCESS_REQUEST_MAX_ID_LENGTH = 128
export const ACCESS_REQUEST_MAX_DAILY_SUBMISSIONS = 100
export const ACCESS_REQUEST_MAX_PENDING = 100
/** How many people one workspace's request for an item can hold, since a decision settles them all. */
export const ACCESS_REQUEST_MAX_JOINED = 100
export const ACCESS_REQUEST_SUBMISSION_WINDOW_MS = 24 * 60 * 60 * 1000
/** How long a workspace membership request waits for review before it expires. */
export const WORKSPACE_MEMBERSHIP_REQUEST_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** Why a pending request that reached its expiry was closed. */
export const ACCESS_REQUEST_EXPIRED_REASON = 'Expired after 30 days'
/** Why a pending request was closed when its requester asked for the same item again. */
export const ACCESS_REQUEST_REPLACED_REASON = 'Replaced by a newer request for the same access.'
/** Why a workspace's pending requests were cancelled when it left their organization. */
export const WORKSPACE_LEFT_ORGANIZATION_REASON = 'The workspace left the organization.'
