import { savedCredentialTokenParam } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

type ToolParams = ToolConfig['params']

export const zoominfoAuthParams = {
  clientId: {
    type: 'string',
    required: true,
    visibility: 'user-only',
    description: 'ZoomInfo OAuth client ID',
  },
  clientSecret: {
    type: 'string',
    required: true,
    visibility: 'user-only',
    description: 'ZoomInfo OAuth client secret',
  },
  accessToken: savedCredentialTokenParam('ZoomInfo'),
} satisfies ToolParams

/** Company filters shared by the search endpoints. */
export const zoominfoFirmographicParams = {
  companyType: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Company types as a JSON array or comma-separated list: private, public, npo, education, government, other',
  },
  industryCodes: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Industry codes — JSON array or comma-separated list. Sent to the API as a comma-separated string. Use Lookup Data for accepted values.',
  },
  industryKeywords: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Industry keywords joined with AND or OR, e.g. "software AND security"',
  },
  techAttributeTagList: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Technology product tags as a JSON array or comma-separated list. Use Lookup Data (tech-products) to find them.',
  },
  country: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Country of the company address',
  },
  state: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'State or province of the company address',
  },
  metroRegion: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'US/Canada metro region (comma-separated for multiple)',
  },
  zipCode: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Zip or postal code of the company address',
  },
  zipCodeRadiusMiles: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Radius in miles around zipCode: 10, 25, 50, 100, or 250',
  },
  revenueMin: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Minimum annual revenue in thousands USD',
  },
  revenueMax: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Maximum annual revenue in thousands USD',
  },
  employeeRangeMin: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Minimum employee count',
  },
  employeeRangeMax: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Maximum employee count',
  },
} satisfies ToolParams

/** Intent signal filters. */
export const zoominfoSignalParams = {
  signalStartDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Earliest signal date (YYYY-MM-DD)',
  },
  signalEndDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Latest signal date (YYYY-MM-DD)',
  },
  signalScoreMin: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Minimum signal score (60-100)',
  },
  signalScoreMax: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Maximum signal score (60-100)',
  },
  audienceStrengthMin: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Minimum audience strength (A-E, A is largest)',
  },
  audienceStrengthMax: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Maximum audience strength (A-E, A is largest)',
  },
  findRecommendedContacts: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Include recommended contacts (default true)',
  },
} satisfies ToolParams

/** News filters. */
export const zoominfoNewsParams = {
  categories: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'News categories as JSON array or comma-separated list. Use Lookup Data for accepted values.',
  },
  url: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'News source URLs as JSON array or comma-separated list',
  },
  pageDateMin: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Earliest publish date (YYYY-MM-DD)',
  },
  pageDateMax: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Latest publish date (YYYY-MM-DD)',
  },
} satisfies ToolParams

/** Scoop filters. */
export const zoominfoScoopParams = {
  scoopType: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Scoop type IDs as a JSON array or comma-separated list. Use Lookup Data (scoop-types) for accepted values.',
  },
  scoopTopic: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Scoop topic IDs as a JSON array or comma-separated list. Use Lookup Data (scoop-topics) for accepted values.',
  },
  scoopDescription: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Words to find in the scoop description, separated by spaces',
  },
  department: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Scoop departments as a JSON array or comma-separated list. Use Lookup Data (scoop-departments) for accepted values.',
  },
  publishedStartDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Earliest scoop publish date (YYYY-MM-DD)',
  },
  publishedEndDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Latest scoop publish date (YYYY-MM-DD)',
  },
} satisfies ToolParams

/** Any documented search filter without a dedicated param. */
export const zoominfoAdditionalFiltersParam = {
  additionalFilters: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'JSON object with any other filter ZoomInfo documents for this endpoint, keyed by its API name, e.g. {"continent":"Europe"}. Use Lookup Search Fields to list them. A dedicated filter wins over the same key here.',
  },
} satisfies ToolParams

export const zoominfoPageParams = {
  page: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Page number (1-based)',
  },
  rpp: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Results per page (1-100, default 25)',
  },
} satisfies ToolParams
