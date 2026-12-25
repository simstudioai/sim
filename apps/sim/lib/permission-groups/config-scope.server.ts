import { cache } from 'react'
import type { DbOrTx } from '@/lib/db/types'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import {
  type ActingSubject,
  authenticatedPerson,
  grantHolderId,
  NO_PERSON,
} from '@/lib/permission-groups/governed-subject'
import type { PermissionGroupScopeKey } from '@/lib/permission-groups/request-scope.server'
import { getPermissionGroupConfigStore } from '@/lib/permission-groups/request-scope.server'
import {
  getUserPermissionConfig,
  resolveVerifiedUserAccessControlContext,
} from '@/lib/permission-groups/resolve.server'

async function resolveConfig(
  subject: ActingSubject,
  workspaceId: string,
  organizationId: string | null | undefined,
  executor?: DbOrTx
): Promise<PermissionGroupConfig | null> {
  if (organizationId === undefined) return getUserPermissionConfig(subject, workspaceId, executor)
  const context = await resolveVerifiedUserAccessControlContext(
    subject,
    workspaceId,
    organizationId,
    executor
  )
  return context.config
}

/**
 * Memoized for a React server request, so an RSC render that resolves the same
 * viewer twice still makes one query. Both paths delegate here, so the scope and
 * the React cache can never disagree. Keyed by the person whose grants apply, or null: React
 * compares arguments by identity, and nothing else about a subject changes the config.
 */
const resolveCached = cache(
  (
    holderId: string | null,
    workspaceId: string,
    organizationId: string | null | undefined
  ): Promise<PermissionGroupConfig | null> =>
    resolveConfig(holderId ? authenticatedPerson(holderId) : NO_PERSON, workspaceId, organizationId)
)

/**
 * The permission-group config governing `subject` in `workspaceId`, resolved at
 * most once per scope. An explicit executor bypasses both caches so transaction
 * reauthorization cannot reuse policy read before acquiring its locks.
 *
 * Caches the promise rather than the value, so concurrent callers share one
 * query instead of racing to start several. Caches `null` too — "no group
 * governs this user" is the common answer and the one least worth re-asking.
 *
 * Outside a scope this degrades to the React memo, and outside a request to a
 * direct call: slower, never wrong.
 *
 * Pass `undefined` for `organizationId` when the caller has not already loaded
 * the workspace — a raw route, typically. The resolver looks it up, and both
 * forms share this memo, so a request that mixes them still queries once.
 *
 * `organizationId` is deliberately NOT part of the key, and adding it would
 * split the cache and double the queries for no gain. Both arms end in
 * `resolveUserAccessControlContextForOrganization(subject, workspaceId, org)`;
 * they differ only in where `org` came from, and a caller may only pass the
 * organization of the very workspace it names — it is a value it loaded off
 * that workspace, not an independent argument. So `organizationId` is a
 * function of `workspaceId`, and the key already carries it. A caller that
 * passed some *other* organization would be resolving the wrong group with or
 * without this memo, and would fail open (no group in that organization targets
 * this workspace, so nothing restricts); that is a call-site invariant, which
 * is why the parameter is documented as "already loaded" rather than free.
 */
export function resolvePermissionGroupConfig(
  subject: ActingSubject,
  workspaceId: string,
  organizationId: string | null | undefined,
  executor?: DbOrTx
): Promise<PermissionGroupConfig | null> {
  if (executor) return resolveConfig(subject, workspaceId, organizationId, executor)
  const holderId = grantHolderId(subject)
  const store = getPermissionGroupConfigStore()
  if (!store) return resolveCached(holderId, workspaceId, organizationId)

  const key: PermissionGroupScopeKey = `${holderId ?? ''}:${workspaceId}`
  const existing = store.get(key)
  if (existing) return existing

  const pending = resolveCached(holderId, workspaceId, organizationId)
  store.set(key, pending)
  return pending
}
