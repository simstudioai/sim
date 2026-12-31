import { cache } from 'react'
import type { DbOrTx } from '@/lib/db/types'
import type { PermissionAccess } from '@/lib/permission-groups/exemption-use.server'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import type { PermissionGroupScopeKey } from '@/lib/permission-groups/request-scope.server'
import { getPermissionGroupConfigStore } from '@/lib/permission-groups/request-scope.server'
import {
  getUserPermissionAccess,
  type PermissionResolutionOptions,
  resolveVerifiedUserAccessControlContext,
} from '@/lib/permission-groups/resolve.server'

/**
 * Memoized for a React server request, so an RSC render that resolves the same
 * viewer twice still makes one query. Both paths delegate here, so the scope and
 * the React cache can never disagree.
 */
const resolveCached = cache(
  async (
    userId: string | null,
    workspaceId: string,
    organizationId: string | null | undefined,
    grants: boolean
  ): Promise<PermissionAccess> =>
    organizationId === undefined
      ? getUserPermissionAccess(userId, workspaceId, { grants })
      : resolveVerifiedUserAccessControlContext(userId, workspaceId, organizationId, { grants })
)

/**
 * The permission-group config governing `userId` in `workspaceId`, resolved at
 * most once per scope. `null` for `userId` is the workspace acting with no person, so the group
 * and the workspace's grants apply. An explicit executor bypasses both caches so transaction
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
 * `resolveUserAccessControlContextForOrganization(userId, workspaceId, org)`;
 * they differ only in where `org` came from, and a caller may only pass the
 * organization of the very workspace it names — it is a value it loaded off
 * that workspace, not an independent argument. So `organizationId` is a
 * function of `workspaceId`, and the key already carries it. A caller that
 * passed some *other* organization would be resolving the wrong group with or
 * without this memo, and would fail open (no group in that organization targets
 * this workspace, so nothing restricts); that is a call-site invariant, which
 * is why the parameter is documented as "already loaded" rather than free.
 */
export async function resolvePermissionGroupConfig(
  userId: string | null,
  workspaceId: string,
  organizationId: string | null | undefined,
  options: PermissionResolutionOptions,
  executor?: DbOrTx
): Promise<PermissionGroupConfig | null> {
  return (
    await resolvePermissionGroupAccess(userId, workspaceId, organizationId, options, executor)
  ).config
}

/**
 * {@link resolvePermissionGroupConfig} with the group the person's exemption lifted, for a gate
 * that refuses: it notes what an exemption let through.
 */
export function resolvePermissionGroupAccess(
  userId: string | null,
  workspaceId: string,
  organizationId: string | null | undefined,
  options: PermissionResolutionOptions,
  executor?: DbOrTx
): Promise<PermissionAccess> {
  if (executor) {
    return organizationId === undefined
      ? getUserPermissionAccess(userId, workspaceId, options, executor)
      : resolveVerifiedUserAccessControlContext(
          userId,
          workspaceId,
          organizationId,
          options,
          executor
        )
  }
  const { grants } = options
  const store = getPermissionGroupConfigStore()
  if (!store) return resolveCached(userId, workspaceId, organizationId, grants)

  const key: PermissionGroupScopeKey = `${userId ?? ''}:${workspaceId}:${grants ? 'grants' : 'group'}`
  const existing = store.get(key)
  if (existing) return existing

  const pending = resolveCached(userId, workspaceId, organizationId, grants)
  store.set(key, pending)
  return pending
}
