import {
  ANONYMOUS_USER_ID,
  type ApiKeyAccess,
  type PersonalApiKeyPrincipal,
  type WorkspaceApiKeyPrincipal,
} from '@sim/auth/principal'
import { PERSONAL_API_KEY_SCOPES, type PersonalApiKeyScope } from '@sim/db/personal-api-key-scopes'
import type { ApiKeyAuthResult } from '@/lib/api-key/service'

interface PersonalApiKeyRecord {
  id: string
  userId: string
  name: string
  access: ApiKeyAccess
  /** The stored list; null only for a key from before scopes existed. */
  scopes: readonly string[] | null
}

/**
 * The scopes a personal key's row grants. A key from before scopes holds all of them, bounded by its
 * access. Any other list grants only the scopes it names that exist, and `api:write` only beside
 * write access, so a malformed or empty list grants nothing.
 */
export function readPersonalKeyScopes({
  access,
  scopes,
}: Pick<PersonalApiKeyRecord, 'access' | 'scopes'>): PersonalApiKeyScope[] {
  return PERSONAL_API_KEY_SCOPES.filter(
    (scope) =>
      (scopes === null || scopes.includes(scope)) && (scope !== 'api:write' || access === 'write')
  )
}

/** The principal a personal key's row stands for, for every authenticator. */
export function personalApiKeyPrincipal(key: PersonalApiKeyRecord): PersonalApiKeyPrincipal {
  const scopes = readPersonalKeyScopes(key)
  return {
    kind: 'personal_api_key',
    userId: key.userId,
    keyId: key.id,
    access: scopes.includes('api:write') ? 'write' : 'read',
    scopes,
    keyName: key.name,
  }
}

/** Who every API caller is when authentication is disabled: a key that may do anything. */
export const AUTH_DISABLED_PRINCIPAL = personalApiKeyPrincipal({
  id: 'auth-disabled',
  userId: ANONYMOUS_USER_ID,
  name: 'auth-disabled',
  access: 'write',
  scopes: null,
})

/** The principal a successful `authenticateApiKeyFromHeader` result identifies. */
export function apiKeyPrincipal(
  result: ApiKeyAuthResult
): PersonalApiKeyPrincipal | WorkspaceApiKeyPrincipal {
  if (!result.success || !result.keyId || !result.keyType || !result.access) {
    throw new Error('API key authentication returned incomplete identity')
  }
  if (result.keyType === 'personal') {
    const { userId, keyId, keyName, access, scopes } = result
    if (!userId || keyName === undefined || scopes === undefined) {
      throw new Error('Personal API key authentication returned incomplete identity')
    }
    return personalApiKeyPrincipal({ id: keyId, userId, name: keyName, access, scopes })
  }
  if (!result.workspaceId) {
    throw new Error('Workspace API key authentication returned no workspace scope')
  }
  return {
    kind: 'workspace_api_key',
    workspaceId: result.workspaceId,
    keyId: result.keyId,
    access: result.access,
  }
}
