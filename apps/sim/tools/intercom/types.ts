import { createLogger } from '@sim/logger'
import type { OutputProperty } from '@/tools/types'

const logger = createLogger('Intercom')

/**
 * Shared output property definitions for Intercom API responses.
 * These are reusable across all Intercom tools to ensure consistency.
 * Based on official Intercom API documentation:
 * - https://developers.intercom.com/docs/references/rest-api/api.intercom.io/contacts/contact
 * - https://developers.intercom.com/docs/references/rest-api/api.intercom.io/conversations/conversation
 * - https://developers.intercom.com/docs/references/rest-api/api.intercom.io/companies/company
 * - https://developers.intercom.com/docs/references/rest-api/api.intercom.io/admins/admin
 * - https://developers.intercom.com/docs/references/rest-api/api.intercom.io/tickets/ticket
 */

// Location Output Properties

/**
 * Output definition for location object (nested in contact)
 * Based on Intercom API location object structure
 */
const INTERCOM_LOCATION_OUTPUT_PROPERTIES = {
  type: { type: 'string', description: 'Object type (location)' },
  city: { type: 'string', description: 'City name', optional: true },
  region: { type: 'string', description: 'Region or state name', optional: true },
  country: { type: 'string', description: 'Country name', optional: true },
  country_code: { type: 'string', description: 'ISO country code', optional: true },
  continent_code: { type: 'string', description: 'Continent code', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete location output definition
 */
const INTERCOM_LOCATION_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Location information for the contact',
  optional: true,
  properties: INTERCOM_LOCATION_OUTPUT_PROPERTIES,
}

// Social Profiles Output Properties

/**
 * Output definition for social profile object
 */
const INTERCOM_SOCIAL_PROFILE_OUTPUT_PROPERTIES = {
  type: { type: 'string', description: 'Social network type (e.g., twitter, facebook)' },
  name: { type: 'string', description: 'Social network name' },
  url: { type: 'string', description: 'Profile URL', optional: true },
  username: { type: 'string', description: 'Username on the social network', optional: true },
  id: { type: 'string', description: 'User ID on the social network', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete social profiles output definition
 */
const INTERCOM_SOCIAL_PROFILES_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Social profiles of the contact',
  optional: true,
  properties: {
    type: { type: 'string', description: 'Object type (social_profile.list)' },
    data: {
      type: 'array',
      description: 'Array of social profile objects',
      items: {
        type: 'object',
        properties: INTERCOM_SOCIAL_PROFILE_OUTPUT_PROPERTIES,
      },
    },
  },
}

// List Reference Output Properties (tags, notes, companies on contact)

/**
 * Output definition for list reference objects (used for tags, notes, companies on contacts)
 */
const INTERCOM_LIST_REFERENCE_OUTPUT_PROPERTIES = {
  type: { type: 'string', description: 'List type identifier' },
  url: { type: 'string', description: 'URL to fetch full list' },
  data: { type: 'array', description: 'Array of objects (up to 10)' },
  has_more: { type: 'boolean', description: 'Whether there are more items beyond this list' },
  total_count: { type: 'number', description: 'Total number of items' },
} as const satisfies Record<string, OutputProperty>

// Tag Output Properties

// Admin Output Properties

// Contact Output Properties

/**
 * Core contact properties (common fields)
 */
const INTERCOM_CONTACT_CORE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Unique identifier for the contact' },
  type: { type: 'string', description: 'Object type (contact)' },
  role: { type: 'string', description: 'Role of the contact (user or lead)' },
  email: { type: 'string', description: 'Email address of the contact', optional: true },
  email_domain: { type: 'string', description: 'Email domain of the contact', optional: true },
  phone: { type: 'string', description: 'Phone number of the contact', optional: true },
  name: { type: 'string', description: 'Name of the contact', optional: true },
  avatar: { type: 'string', description: 'Avatar URL of the contact', optional: true },
  owner_id: {
    type: 'string',
    description: 'ID of the admin assigned account ownership',
    optional: true,
  },
  external_id: {
    type: 'string',
    description: 'External identifier provided by the client',
    optional: true,
  },
  workspace_id: { type: 'string', description: 'Workspace ID the contact belongs to' },
} as const satisfies Record<string, OutputProperty>

/**
 * Contact timestamp properties
 */
const INTERCOM_CONTACT_TIMESTAMP_OUTPUT_PROPERTIES = {
  created_at: { type: 'number', description: 'Unix timestamp when contact was created' },
  updated_at: { type: 'number', description: 'Unix timestamp when contact was last updated' },
  signed_up_at: {
    type: 'number',
    description: 'Unix timestamp when user signed up',
    optional: true,
  },
  last_seen_at: {
    type: 'number',
    description: 'Unix timestamp when user was last seen',
    optional: true,
  },
  last_contacted_at: {
    type: 'number',
    description: 'Unix timestamp when contact was last contacted',
    optional: true,
  },
  last_replied_at: {
    type: 'number',
    description: 'Unix timestamp when contact last replied',
    optional: true,
  },
  last_email_opened_at: {
    type: 'number',
    description: 'Unix timestamp when contact last opened an email',
    optional: true,
  },
  last_email_clicked_at: {
    type: 'number',
    description: 'Unix timestamp when contact last clicked an email link',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Contact behavior properties
 */
const INTERCOM_CONTACT_BEHAVIOR_OUTPUT_PROPERTIES = {
  has_hard_bounced: {
    type: 'boolean',
    description: 'Whether email to this contact has hard bounced',
    optional: true,
  },
  marked_email_as_spam: {
    type: 'boolean',
    description: 'Whether contact marked email as spam',
    optional: true,
  },
  unsubscribed_from_emails: {
    type: 'boolean',
    description: 'Whether contact is unsubscribed from emails',
    optional: true,
  },
  browser: { type: 'string', description: 'Browser used by contact', optional: true },
  browser_version: { type: 'string', description: 'Browser version', optional: true },
  browser_language: { type: 'string', description: 'Browser language setting', optional: true },
  os: { type: 'string', description: 'Operating system', optional: true },
  language_override: { type: 'string', description: 'Language override setting', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete contact output properties combining all contact-related properties
 */
export const INTERCOM_CONTACT_OUTPUT_PROPERTIES = {
  ...INTERCOM_CONTACT_CORE_OUTPUT_PROPERTIES,
  ...INTERCOM_CONTACT_TIMESTAMP_OUTPUT_PROPERTIES,
  ...INTERCOM_CONTACT_BEHAVIOR_OUTPUT_PROPERTIES,
  custom_attributes: { type: 'object', description: 'Custom attributes set on the contact' },
  tags: {
    type: 'object',
    description: 'Tags associated with the contact (up to 10 displayed)',
    optional: true,
    properties: INTERCOM_LIST_REFERENCE_OUTPUT_PROPERTIES,
  },
  notes: {
    type: 'object',
    description: 'Notes associated with the contact (up to 10 displayed)',
    optional: true,
    properties: INTERCOM_LIST_REFERENCE_OUTPUT_PROPERTIES,
  },
  companies: {
    type: 'object',
    description: 'Companies associated with the contact (up to 10 displayed)',
    optional: true,
    properties: INTERCOM_LIST_REFERENCE_OUTPUT_PROPERTIES,
  },
  location: INTERCOM_LOCATION_OUTPUT,
  social_profiles: INTERCOM_SOCIAL_PROFILES_OUTPUT,
} as const satisfies Record<string, OutputProperty>

// Company Output Properties

// Conversation Output Properties

// Ticket Output Properties

// Pagination Output Properties

export function buildIntercomUrl(path: string): string {
  return `https://api.intercom.io${path}`
}

export function handleIntercomError(data: any, status: number, operation: string): never {
  logger.error(`Intercom API request failed for ${operation}`, { data, status })

  const errorMessage = data.errors?.[0]?.message || data.error || data.message || 'Unknown error'
  throw new Error(`Intercom ${operation} failed: ${errorMessage}`)
}
