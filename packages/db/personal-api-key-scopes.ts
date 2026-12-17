/**
 * Scopes a personal API key may be granted. `api:read` and `api:write` are the General API; neither
 * implies organization Search or the Assistant. Dependency-free: the schema, `@sim/auth`, and the
 * browser-reachable API contracts all derive their types from it.
 */
export const PERSONAL_API_KEY_SCOPES = [
  'api:read',
  'api:write',
  'search:read',
  'assistant:use',
] as const

export type PersonalApiKeyScope = (typeof PERSONAL_API_KEY_SCOPES)[number]

export const GENERAL_API_SCOPES = [
  'api:read',
  'api:write',
] as const satisfies readonly PersonalApiKeyScope[]

/** The General API scope of a key with this access. */
export function generalApiScope(access: 'read' | 'write'): PersonalApiKeyScope {
  return access === 'write' ? 'api:write' : 'api:read'
}

/** The General API access `scopes` give, or null for none. */
export function generalApiAccess(scopes: readonly PersonalApiKeyScope[]): 'read' | 'write' | null {
  if (scopes.includes('api:write')) return 'write'
  return scopes.includes('api:read') ? 'read' : null
}

export function isGeneralApiScope(scope: PersonalApiKeyScope): boolean {
  return generalApiAccess([scope]) !== null
}
