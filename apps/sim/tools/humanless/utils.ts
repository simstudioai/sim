import type { InboxParams } from '@/tools/humanless/types'

export const HUMANLESS_OAUTH = {
  required: true,
  provider: 'humanless',
  credentialKind: 'service-account',
} as const

export const HUMANLESS_AUTH = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Saved Humanless API key',
  },
} as const

export const humanlessHeaders = ({ accessToken }: InboxParams) => ({
  Authorization: `Bearer ${accessToken}`,
  'Content-Type': 'application/json',
})

export function inboxUrl(id: string) {
  const value = id.trim()
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)) {
    throw new Error('Enter a Humanless identity UUID')
  }
  return `https://api.usehumanless.com/v1/identities/${value}`
}
