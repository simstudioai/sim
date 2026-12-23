import type { WorkspaceCredential } from '@/lib/api/contracts/credentials'
import type { OrganizationCredential } from '@/lib/api/contracts/organization-credentials'
import type { V2Credential } from '@/lib/api/contracts/v2/credentials'
import {
  type CredentialActorContext,
  requireOrdinaryCredentialType,
} from '@/lib/credentials/access'
import type {
  CredentialRow,
  CredentialWithConnectionState,
  VisibleWorkspaceCredential,
} from '@/lib/credentials/queries'
import { getMissingConnectionScopes } from '@/lib/oauth/utils'

type PublicCredentialSource =
  | VisibleWorkspaceCredential
  | (CredentialRow & { hasServiceAccountKey: boolean; role: 'admin' | 'member' })

/**
 * `missingScopes` for an OAuth connection whose stored grant lacks scopes the connect flow now
 * requests, or nothing. Informational: the connection keeps working for the tools it covers.
 */
function missingScopesOf(
  row: Pick<VisibleWorkspaceCredential, 'type' | 'providerId' | 'grantedScope'>
): { missingScopes?: string[] } {
  if (row.type !== 'oauth') return {}
  const missingScopes = getMissingConnectionScopes(row.providerId, row.grantedScope)
  return missingScopes.length > 0 ? { missingScopes } : {}
}

/**
 * Whether a connection still works, the same on both surfaces: when its saved token stops working,
 * and whether an OAuth connection's refresh was revoked so only reconnecting restores it.
 */
function connectionStatusOf(row: CredentialRow | VisibleWorkspaceCredential): {
  expiresAt?: string
  needsReconnect?: true
} {
  const expiresAt = savedTokenExpiresAt(row)
  return {
    ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
    ...(row.type === 'oauth' && 'refreshRevokedAt' in row && row.refreshRevokedAt
      ? { needsReconnect: true as const }
      : {}),
  }
}

/** Serializes connection metadata field by field so encrypted columns can never reach the wire. */
export function toV2Credential(row: PublicCredentialSource): V2Credential {
  if (row.type !== 'oauth' && row.type !== 'service_account') {
    throw new Error(`Secret credential type ${row.type} reached the credentials API`)
  }

  return {
    id: row.id,
    type: row.type,
    displayName: row.displayName,
    description: row.description,
    providerId: row.providerId,
    accountId: row.accountId,
    hasServiceAccountKey: row.hasServiceAccountKey,
    ...connectionStatusOf(row),
    ...missingScopesOf(row),
    role: row.role,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * When a credential's saved token stops working. Only a service account's pasted token and a
 * personal token keep their expiry on the row; an OAuth grant's tokens live on its account.
 */
function savedTokenExpiresAt(row: CredentialRow | VisibleWorkspaceCredential): Date | null {
  if (row.type !== 'service_account' && row.type !== 'personal_token') return null
  return row.accessTokenExpiresAt ?? null
}

/** Serializes credential metadata for the internal workspace surface. */
export function toWorkspaceCredential(
  row: CredentialRow | CredentialWithConnectionState | VisibleWorkspaceCredential,
  access?: CredentialActorContext
): WorkspaceCredential {
  if (!row.workspaceId && !(row.type === 'personal_token' && row.organizationId))
    throw new Error('Workspace credential presentation requires workspace ownership')
  const type = requireOrdinaryCredentialType(row.type)
  if (!row.createdBy) throw new Error(`Credential ${row.id} has no creator`)
  const role = access?.isAdmin
    ? 'admin'
    : (access?.member?.role ?? ('role' in row ? row.role : undefined))
  const status = access?.member?.status ?? (access?.isAdmin ? 'active' : undefined)
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    ...(row.organizationId ? { organizationId: row.organizationId } : {}),
    type,
    displayName: row.displayName,
    description: row.description,
    unredacted: row.unredacted,
    providerId: row.providerId,
    accountId: row.accountId,
    envKey: row.envKey,
    envOwnerUserId: row.envOwnerUserId,
    ...(row.type === 'personal_token' && row.providerTenantId
      ? { instanceUrl: row.providerTenantId }
      : {}),
    ...connectionStatusOf(row),
    ...missingScopesOf(row),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(role ? { role } : {}),
    ...(status ? { status } : {}),
  }
}

/** Projects only public metadata from an organization-owned connection. */
export function toOrganizationCredential(row: CredentialRow): OrganizationCredential {
  if (
    !row.organizationId ||
    row.workspaceId ||
    (row.type !== 'oauth' && row.type !== 'service_account') ||
    !row.createdBy
  ) {
    throw new Error('Organization credential presentation requires an organization connection')
  }
  const expiresAt = savedTokenExpiresAt(row)
  return {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: null,
    type: row.type,
    displayName: row.displayName,
    description: row.description,
    unredacted: false,
    providerId: row.providerId,
    accountId: row.accountId,
    envKey: null,
    envOwnerUserId: null,
    ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    role: 'admin',
    status: 'active',
  }
}
