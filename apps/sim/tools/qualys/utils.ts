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

/** The credential fields every in-process Qualys operation receives. */
export interface QualysCredentialParams {
  accessToken: string
  domain: string
}

/** Builds the standard response transformer for Qualys in-process operations. */
export function createQualysTransformResponse<R extends { success: boolean; output: unknown }>(
  fallbackError: string
) {
  return async (response: Response): Promise<R> => {
    const data = await response.json()
    if (!response.ok || data.success === false) {
      throw new Error(data.error || fallbackError)
    }
    return { success: true, output: data.output } as R
  }
}
