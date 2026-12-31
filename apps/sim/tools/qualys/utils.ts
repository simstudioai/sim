import type { OAuthConfig, ToolConfig } from '@/tools/types'

/**
 * Every Qualys tool runs on a saved Qualys credential. The executor fills the token and the
 * platform id (`domain`) from the credential, and a 401 renews the shared token once.
 */
export const QUALYS_CREDENTIAL_OAUTH = {
  required: true,
  provider: 'qualys',
  credentialKind: 'service-account',
  authoritativeParams: ['domain'],
  retryOnUnauthorized: true,
} as const satisfies OAuthConfig

/** The hidden params the saved credential supplies. */
export const QUALYS_CREDENTIAL_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Token supplied by the saved Qualys credential',
  },
  domain: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Qualys platform supplied by the saved Qualys credential',
  },
} as const satisfies ToolConfig['params']

/** The VMDR host filters List Host Detections and List Hosts share. */
export const QUALYS_HOST_FILTER_PARAMS = {
  hostIds: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Only these VMDR host IDs, comma separated, ranges allowed',
  },
  idMin: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Start from this host ID; pass the previous page's nextIdMin",
  },
  osPattern: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Only hosts whose operating system matches this regular expression, for example ^Windows',
  },
  tagNames: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Only hosts with these asset tags, comma separated tag names',
  },
  tagMatch: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'With tagNames: any (default) or all',
  },
  truncationLimit: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Hosts per page, 1 to 1000 (default 100)',
  },
} as const satisfies ToolConfig['params']

/** The CSAM filter params Search Assets and Count Assets share. */
export function qualysAssetFilterParams(filtersDescription: string) {
  return {
    filters: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: filtersDescription,
      items: {
        type: 'object',
        properties: {
          field: { type: 'string' },
          operator: { type: 'string' },
          value: { type: 'string' },
        },
        required: ['field', 'operator', 'value'],
      },
    },
    filterOperation: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'How to combine filters: AND (default) or OR',
    },
  } as const satisfies ToolConfig['params']
}
