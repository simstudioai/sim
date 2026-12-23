import { formatDate } from '@sim/utils/formatting'
import { DAY_MS } from '@/lib/api/contracts/api-keys'

/** The lifetimes a new key may be created with. */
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

/** The dates every key row shows, whichever API the key belongs to. */
export interface KeyDates {
  createdAt?: string | null
  lastUsed?: string | null
  expiresAt?: string | null
}

/** A key's row caption: when it was created, when it was last used, and when it expires. */
export function formatKeyCaption({ createdAt, lastUsed, expiresAt }: KeyDates): string {
  const parts: string[] = []
  if (createdAt) parts.push(`Created ${formatDate(new Date(createdAt))}`)
  parts.push(lastUsed ? `Last used ${formatDate(new Date(lastUsed))}` : 'Never used')
  if (expiresAt) {
    const expiry = new Date(expiresAt)
    parts.push(expiry.getTime() <= Date.now() ? 'Expired' : `Expires ${formatDate(expiry)}`)
  }
  return parts.join(' · ')
}
