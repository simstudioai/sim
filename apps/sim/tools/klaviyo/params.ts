import type { ToolConfig } from '@/tools/types'

type KlaviyoParamDefinitions = ToolConfig['params']

/** Hidden private API key the executor fills from the saved Klaviyo credential. */
export const KLAVIYO_ACCESS_TOKEN_PARAM = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Klaviyo private API key resolved from the saved Klaviyo credential',
  },
} as const satisfies KlaviyoParamDefinitions

const PAGE_CURSOR_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description: 'Cursor from a previous response (nextCursor) to fetch the next page',
} as const

/** `page[size]` and `page[cursor]` for an endpoint with the given page-size limits. */
export function klaviyoPageParams(defaultSize: number, maxSize: number) {
  return {
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Results per page, from 1 to ${maxSize}. Defaults to ${defaultSize}.`,
    },
    pageCursor: PAGE_CURSOR_PARAM,
  } as const satisfies KlaviyoParamDefinitions
}

/** `page[cursor]` alone, for endpoints with a fixed page size. */
export const KLAVIYO_CURSOR_PARAM = { pageCursor: PAGE_CURSOR_PARAM } as const

/** A `filter` param documenting the fields and operators the endpoint accepts. */
export function klaviyoFilterParam(allowed: string, example: string) {
  return {
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: `Filter in Klaviyo's JSON:API syntax, e.g. ${example}. Combine conditions with and(...). Allowed: ${allowed}.`,
    },
  } as const satisfies KlaviyoParamDefinitions
}

/** A `sort` param listing the fields the endpoint can sort by. */
export function klaviyoSortParam(fields: string) {
  return {
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: `Field to sort by; prefix with "-" for descending. One of: ${fields}.`,
    },
  } as const satisfies KlaviyoParamDefinitions
}

/** `additional-fields[profile]`, the extra profile data Klaviyo returns only on request. */
export const KLAVIYO_PROFILE_ADDITIONAL_FIELDS_PARAM = {
  additionalFields: {
    type: 'array',
    items: { type: 'string' },
    required: false,
    visibility: 'user-or-llm',
    description:
      'Extra profile data to include, as an array or comma-separated list of: subscriptions, predictive_analytics, hashed_email, hashed_phone_number. Predictive analytics lowers the rate limit.',
  },
} as const satisfies KlaviyoParamDefinitions

/** Writable profile attributes shared by Create Profile, Update Profile, and Create or Update Profile. */
export const KLAVIYO_PROFILE_WRITE_PARAMS = {
  email: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Individual's email address",
  },
  phoneNumber: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Individual's phone number in E.164 format (e.g. +15005550006)",
  },
  externalId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Your ID for this person in an external system, such as a point-of-sale system',
  },
  firstName: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Individual's first name",
  },
  lastName: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Individual's last name",
  },
  organization: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Company or organization the individual works for',
  },
  locale: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Locale as an IETF BCP 47 language tag (e.g. en-US)',
  },
  title: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Individual's job title",
  },
  image: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'URL of a profile image',
  },
  location: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Location as a JSON object with any of: address1, address2, city, country, region, zip, timezone, ip, latitude, longitude',
  },
  properties: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom profile properties as a JSON object of key/value pairs',
  },
} as const satisfies KlaviyoParamDefinitions

/** Who to subscribe or unsubscribe: one profile by its fields, or several through `profiles`. */
export const KLAVIYO_CONSENT_PROFILE_PARAMS = {
  email: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Email address of the profile. Required for email channels.',
  },
  phoneNumber: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Phone number of the profile in E.164 format. Required for SMS channels.',
  },
  profileId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Klaviyo profile ID, used to look up the profile alongside its email or phone number (not on its own)',
  },
  profiles: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Several profiles instead of the single profile fields, as a JSON array of objects with email and/or phoneNumber, plus an optional id',
  },
} as const satisfies KlaviyoParamDefinitions

/** Writable catalog item attributes shared by create and update. */
export const KLAVIYO_CATALOG_ITEM_WRITE_PARAMS = {
  price: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Price shown for the item in emails',
  },
  imageFullUrl: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'URL of a full-size image of the item',
  },
  imageThumbnailUrl: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'URL of a thumbnail image of the item',
  },
  images: {
    type: 'array',
    items: { type: 'string' },
    required: false,
    visibility: 'user-or-llm',
    description: 'Image URLs, as an array or comma-separated list. Pass [] to remove every image',
  },
  customMetadata: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Flat JSON object of custom metadata (max 100 KB)',
  },
  published: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether the item is published',
  },
  categoryIds: {
    type: 'array',
    items: { type: 'string' },
    required: false,
    visibility: 'user-or-llm',
    description:
      'Catalog category IDs the item belongs to (e.g. $custom:::$default:::APPAREL), as an array or comma-separated list',
  },
} as const satisfies KlaviyoParamDefinitions
