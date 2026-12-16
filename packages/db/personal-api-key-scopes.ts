/**
 * Scopes a personal API key may be granted. `api:read` and `api:write` are the General API, and
 * neither implies the others: a key reaches organization Search or the Assistant only when it names
 * that scope. Dependency-free: the schema, `@sim/auth`, and the browser-reachable API contracts all
 * derive their types from it.
 */
export const PERSONAL_API_KEY_SCOPES = [
  'api:read',
  'api:write',
  'search:read',
  'assistant:use',
] as const

export type PersonalApiKeyScope = (typeof PERSONAL_API_KEY_SCOPES)[number]

/** The General API scope of a key with this access. */
export function generalApiScope(access: 'read' | 'write'): PersonalApiKeyScope {
  return access === 'write' ? 'api:write' : 'api:read'
}

export function isGeneralApiScope(scope: PersonalApiKeyScope): boolean {
  return scope === 'api:read' || scope === 'api:write'
}
