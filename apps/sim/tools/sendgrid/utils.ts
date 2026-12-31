import { defineCredentialRegions } from '@/tools/shared/credential-regions'

/** Parses a param given as JSON text, naming the param when the text isn't valid JSON. */
export function parseJsonParam(name: string, value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    throw new Error(`${name} must be valid JSON`)
  }
}

/**
 * Reads list IDs given as comma-separated text or as an array. A reference to another block's
 * output that holds an array arrives as the array's JSON text.
 */
export function parseListIds(value: unknown): string[] {
  const isJsonArray = typeof value === 'string' && value.trim().startsWith('[')
  const listIds = isJsonArray ? parseJsonParam('listIds', value) : value
  return (Array.isArray(listIds) ? listIds : String(listIds ?? '').split(','))
    .map((id) => String(id).trim())
    .filter(Boolean)
}

/**
 * SendGrid's v3 API hosts: global users and subusers call api.sendgrid.com, and regional subusers
 * in the EU call api.eu.sendgrid.com. Marketing Campaigns features are not available to EU
 * subusers. See https://www.twilio.com/docs/sendgrid/api-reference/mail-send and
 * https://www.twilio.com/docs/sendgrid/data-residency/faq
 */
export const SENDGRID_REGIONS = defineCredentialRegions({
  service: 'SendGrid',
  noun: 'region',
  regions: {
    global: { origin: 'https://api.sendgrid.com', label: 'Global (api.sendgrid.com)' },
    eu: { origin: 'https://api.eu.sendgrid.com', label: 'EU subuser (api.eu.sendgrid.com)' },
  },
  defaultRegion: 'global',
  basePath: '/v3',
})
