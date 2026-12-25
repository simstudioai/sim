import {
  GENERAL_API_SCOPES,
  generalApiAccess,
  type PersonalApiKeyScope,
} from '@sim/db/personal-api-key-scopes'
import type { ApiKeyAccessLevel } from '@/lib/api/contracts/api-keys'

/** The scopes a key can be created with. `api:write` stands for the General API at either access. */
const KEY_SCOPE_OPTIONS: { value: PersonalApiKeyScope; label: string }[] = [
  { value: 'api:write', label: 'General API' },
  { value: 'search:read', label: 'Search' },
  { value: 'assistant:use', label: 'Assistant' },
]

/** The options `scopes` cover, in form order. */
export function keyScopeOptions(scopes: readonly PersonalApiKeyScope[]) {
  return KEY_SCOPE_OPTIONS.filter(({ value }) =>
    value === 'api:write' ? generalApiAccess(scopes) !== null : scopes.includes(value)
  )
}

/**
 * The tags on a key's row. A key for the General API alone, or from before scopes, says only when it
 * is read-only; any other names what it is for.
 */
export function apiKeyTags(apiKey: {
  access: ApiKeyAccessLevel
  scopes?: PersonalApiKeyScope[] | null
}): string[] {
  const scopes = apiKey.scopes ?? GENERAL_API_SCOPES
  const options = keyScopeOptions(scopes)
  const general = generalApiAccess(scopes) !== null
  return [
    ...(general && options.length === 1 ? [] : options.map(({ label }) => label)),
    ...(general && apiKey.access === 'read' ? ['Read only'] : []),
  ]
}
