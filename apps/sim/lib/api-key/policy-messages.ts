/**
 * Shared 403 messages so surfaces gating on API-key workspace scope,
 * `workspace.allowPersonalApiKeys`, or a key's read-only access reject with
 * identical wording.
 */

export const WORKSPACE_KEY_SCOPE_DENIED = 'API key is not authorized for this workspace'

export const PERSONAL_KEY_DENIED = 'Personal API keys are not allowed for this workspace'

/** The 401 an expired key answers with, so its holder knows to replace it rather than recheck it. */
export const API_KEY_EXPIRED = 'API key has expired'

/** Refuses a key that holds only Search or Assistant scopes on a General API surface. */
export const GENERAL_API_SCOPE_REQUIRED =
  'This API key does not include the General API scope. Create a key with General API access.'

/**
 * The reason a matched key was refused, when its holder can act on it, or undefined for any other
 * failure, which a surface answers in its own words.
 */
export function actionableApiKeyError(error: string | undefined): string | undefined {
  return error === API_KEY_EXPIRED || error === GENERAL_API_SCOPE_REQUIRED ? error : undefined
}

export const READ_ONLY_API_KEY_DENIED =
  'This API key is read-only and cannot perform this operation. Use a full-access API key.'
