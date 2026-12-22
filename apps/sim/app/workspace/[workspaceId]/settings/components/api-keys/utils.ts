import {
  GENERAL_API_SCOPES,
  generalApiAccess,
  type PersonalApiKeyScope,
} from '@sim/db/personal-api-key-scopes'
import { formatDate } from '@sim/utils/formatting'
import { type ApiKeyAccessLevel, DAY_MS } from '@/lib/api/contracts/api-keys'

/** The lifetimes a new Sim API key may be created with. */
export const EXPIRY_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'Never' },
] as const

export type ExpiryOption = (typeof EXPIRY_OPTIONS)[number]['value']

export const DEFAULT_EXPIRY: ExpiryOption = 'never'

export function expiresAtFor(expiry: ExpiryOption): string | null {
  return expiry === 'never' ? null : new Date(Date.now() + Number(expiry) * DAY_MS).toISOString()
}

/** The scopes a key can be created with. `api:write` stands for the General API at either access. */
const KEY_SCOPE_OPTIONS: { value: PersonalApiKeyScope; label: string }[] = [
  { value: 'api:write', label: 'General API' },
  { value: 'search:read', label: 'Search' },
  { value: 'assistant:use', label: 'Assistant' },
]

/** The options `scopes` cover, in form order. */
export function keyScopeOptions(scopes: readonly PersonalApiKeyScope[]) {
  return KEY_SCOPE_OPTIONS.filter(({ value }) =>
    value === 'api:write' ? generalApiAccess(scopes) !== null : scopes.includes(value)
  )
}

/**
 * The tags on a key's row. A key for the General API alone, or from before scopes, says only when it
 * is read-only; any other names what it is for.
 */
export function apiKeyTags(apiKey: {
  access: ApiKeyAccessLevel
  scopes?: PersonalApiKeyScope[] | null
}): string[] {
  const scopes = apiKey.scopes ?? GENERAL_API_SCOPES
  const options = keyScopeOptions(scopes)
  const general = generalApiAccess(scopes) !== null
  return [
    ...(general && options.length === 1 ? [] : options.map(({ label }) => label)),
    ...(general && apiKey.access === 'read' ? ['Read only'] : []),
  ]
}

/** A key's row caption: when it was last used and when it expires. */
export function formatApiKeyCaption(apiKey: {
  lastUsed?: string | null
  expiresAt?: string | null
}): string {
  const parts = [
    `last used ${apiKey.lastUsed ? formatDate(new Date(apiKey.lastUsed)).toLowerCase() : 'never'}`,
  ]
  if (apiKey.expiresAt) {
    const expiresAt = new Date(apiKey.expiresAt)
    parts.push(
      expiresAt.getTime() <= Date.now()
        ? 'expired'
        : `expires ${formatDate(expiresAt).toLowerCase()}`
    )
  }
  return parts.join(' · ')
}
