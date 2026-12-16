import { generalApiScope, isGeneralApiScope } from '@sim/db/personal-api-key-scopes'
import { formatDate } from '@sim/utils/formatting'
import { type ApiKeyAccessLevel, type ApiKeyScopes, DAY_MS } from '@/lib/api/contracts/api-keys'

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

/**
 * What a personal key can be created for. The General API is one choice in the form, and its access
 * level a second, though a key stores the two as `api:read` or `api:write`.
 */
const KEY_PURPOSES = [
  { value: 'general', label: 'General API' },
  { value: 'search', label: 'Search' },
  { value: 'assistant', label: 'Assistant' },
] as const

export type KeyPurpose = (typeof KEY_PURPOSES)[number]['value']

function coversPurpose(scopes: ApiKeyScopes, purpose: KeyPurpose): boolean {
  if (purpose === 'search') return scopes.includes('search:read')
  if (purpose === 'assistant') return scopes.includes('assistant:use')
  return scopes.some(isGeneralApiScope)
}

/** The purposes a set of scopes covers, in form order. */
export function keyPurposes(scopes: ApiKeyScopes) {
  return KEY_PURPOSES.filter(({ value }) => coversPurpose(scopes, value))
}

/** The scopes a key created for `purposes` holds. */
export function scopesForPurposes(
  purposes: readonly KeyPurpose[],
  access: ApiKeyAccessLevel
): ApiKeyScopes {
  return purposes.map((purpose) => {
    if (purpose === 'search') return 'search:read'
    if (purpose === 'assistant') return 'assistant:use'
    return generalApiScope(access)
  })
}

/**
 * The tags on a key's row. A key for the General API alone, or from before scopes, says only when it
 * is read-only; any other names what it is for.
 */
export function apiKeyTags(apiKey: {
  access: ApiKeyAccessLevel
  scopes?: ApiKeyScopes | null
}): string[] {
  const purposes = keyPurposes(apiKey.scopes ?? ['api:read'])
  const general = purposes.some(({ value }) => value === 'general')
  return [
    ...(general && purposes.length === 1 ? [] : purposes.map(({ label }) => label)),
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
