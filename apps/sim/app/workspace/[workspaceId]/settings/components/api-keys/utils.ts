import { formatDate } from '@sim/utils/formatting'
import { DAY_MS } from '@/lib/api/contracts/api-keys'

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
