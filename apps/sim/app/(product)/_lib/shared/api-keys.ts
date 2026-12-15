import { DAY_MS, formatInstantDate } from '@/app/(product)/_lib/shared/time'

/** The lifetimes a new Sim API key may be created with. */
export const API_KEY_EXPIRY_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'Never' },
] as const

export type ApiKeyExpiry = (typeof API_KEY_EXPIRY_OPTIONS)[number]['value']

export function apiKeyExpiresAt(expiry: ApiKeyExpiry): string | null {
  return expiry === 'never' ? null : new Date(Date.now() + Number(expiry) * DAY_MS).toISOString()
}

/** A key's row description: its masked value, when it was last used, and when it expires. */
export function apiKeyCaption(apiKey: {
  displayKey: string
  lastUsed?: string | null
  expiresAt?: string | null
}): string {
  const lastUsed = apiKey.lastUsed ? formatInstantDate(apiKey.lastUsed) : 'never'
  const expiry = apiKey.expiresAt
    ? Date.parse(apiKey.expiresAt) <= Date.now()
      ? ' · expired'
      : ` · expires ${formatInstantDate(apiKey.expiresAt)}`
    : ''
  return `${apiKey.displayKey} · last used ${lastUsed}${expiry}`
}
