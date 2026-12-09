/**
 * Builds the Authorization header value for Linear API requests.
 *
 * Linear documents two credential shapes: OAuth access tokens are sent as
 * `Authorization: Bearer <token>`, while personal API keys (prefixed with
 * `lin_api_`) must be sent bare as `Authorization: <key>` with no scheme.
 * This helper detects the personal-key prefix and returns the correct form
 * so tools work with both OAuth connections and pasted API keys.
 *
 * @param accessToken - OAuth access token or Linear personal API key
 * @returns The value to use for the `Authorization` header
 */
export function linearAuthorizationHeader(accessToken: string): string {
  return accessToken.startsWith('lin_api_') ? accessToken : `Bearer ${accessToken}`
}

/** Headers for a Linear GraphQL request. */
export function linearHeaders(params: { accessToken?: string }): Record<string, string> {
  if (!params.accessToken) {
    throw new Error('Missing access token for Linear API request')
  }
  return {
    'Content-Type': 'application/json',
    Authorization: linearAuthorizationHeader(params.accessToken),
  }
}

/**
 * Reads the root field of a Linear GraphQL response. Linear reports failures in `errors`, and a
 * mutation can also answer `success: false`; both throw with Linear's message when it sent one.
 */
export async function readLinearField<T>(
  response: Response,
  field: string,
  failureMessage: string
): Promise<T> {
  const body = (await response.json()) as {
    data?: Record<string, (T & { success?: boolean }) | null> | null
    errors?: Array<{ message?: string }>
  }
  if (body.errors?.length) throw new Error(body.errors[0]?.message || failureMessage)
  const value = body.data?.[field]
  if (!value || value.success === false) throw new Error(failureMessage)
  return value
}

const LINEAR_DEFAULT_PAGE_SIZE = 50
const LINEAR_MAX_PAGE_SIZE = 250

/** Pagination variables for a Linear connection: 50 items by default, at most 250. */
export function linearPage(params: { first?: number; after?: string }): {
  first: number
  after?: string
} {
  const requested = Math.floor(Number(params.first)) || LINEAR_DEFAULT_PAGE_SIZE
  return {
    first: Math.min(Math.max(requested, 1), LINEAR_MAX_PAGE_SIZE),
    after: params.after?.trim() || undefined,
  }
}

/** Linear rejects a query over 10,000 complexity points; the rest is headroom for rounding. */
const LINEAR_COMPLEXITY_BUDGET = 9_500
/** Upper bound on one listed issue's or project's points, without its nested connection. */
const LINEAR_NODE_COMPLEXITY = 14
/** Points for one nested label or team: the object and up to three scalar fields. */
const LINEAR_NESTED_ITEM_COMPLEXITY = 1.3

/**
 * How many labels (or teams) to request per listed node. A nested connection costs its page size
 * times the outer page size, so Linear's default of 50 pushes a large outer page over the limit.
 */
export function linearNestedPageSize(first: number): number {
  const perNode = LINEAR_COMPLEXITY_BUDGET / first - LINEAR_NODE_COMPLEXITY
  return Math.max(
    1,
    Math.min(LINEAR_DEFAULT_PAGE_SIZE, Math.floor(perNode / LINEAR_NESTED_ITEM_COMPLEXITY))
  )
}

/** Drops unset (`undefined`, `null`, blank string) fields, so Linear keeps or defaults them. */
export function definedFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([, value]) => value != null && !(typeof value === 'string' && value.trim() === '')
    )
  )
}

/** {@link definedFields} for an update, which must change at least one field. */
export function definedUpdateFields(fields: Record<string, unknown>): Record<string, unknown> {
  const input = definedFields(fields)
  if (Object.keys(input).length === 0) {
    throw new Error('Provide at least one field to update')
  }
  return input
}

/** A finite number, or `undefined` for an unset value. */
export function linearNumber(value: unknown): number | undefined {
  if (value == null || (typeof value === 'string' && !value.trim())) return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

/** A GraphQL case-insensitive "contains" comparator, or `undefined` when there is no text. */
export function containsText(text: string | undefined): { containsIgnoreCase: string } | undefined {
  const value = text?.trim()
  return value ? { containsIgnoreCase: value } : undefined
}

/** A GraphQL "related entity has this id" filter, or `undefined` when there is no id. */
export function matchesId(id: string | undefined): { id: { eq: string } } | undefined {
  const value = id?.trim()
  return value ? { id: { eq: value } } : undefined
}

/** A filter built from the conditions that are set, or `undefined` when none is. */
export function linearFilter(
  conditions: Record<string, unknown>
): Record<string, unknown> | undefined {
  const filter = definedFields(conditions)
  return Object.keys(filter).length > 0 ? filter : undefined
}
