import type {
  WorkspaceCredential,
  WorkspaceCredentialMember,
} from '@/lib/api/contracts/credentials'
import type { WorkspaceUser } from '@/lib/api/contracts/workspaces'
import type { IntegrationPerson } from '@/app/(product)/_lib/integrations/connect-model'
import type {
  CredentialMember,
  IntegrationCredential,
} from '@/app/(product)/_lib/integrations/credential-model'
import type { IntegrationAccount } from '@/app/(product)/_lib/shared/integrations'

/** The connection kinds an app's page lists, beside the workspace secrets that hold API keys. */
const APP_CREDENTIAL_TYPES = new Set(['oauth', 'service_account', 'personal_token'] as const)
type AppCredentialType = typeof APP_CREDENTIAL_TYPES extends Set<infer T> ? T : never

function isAppCredentialType(type: string): type is AppCredentialType {
  return APP_CREDENTIAL_TYPES.has(type as AppCredentialType)
}

/**
 * A workspace credential in the credential page's vocabulary. A personal token belongs to the
 * person who connected it; anything else is shared through the workspace. A workspace secret opens
 * as a secret under the app it holds a key for, named by its key, with nothing to reconnect; one
 * that holds no app's key passes an empty `appId`. A grant still pending confers no role beyond
 * member. Members arrive with the credential's own read and stay empty until then.
 */
export function toWorkspaceIntegrationCredential(
  credential: WorkspaceCredential,
  {
    appId,
    workspace,
    canReconnect,
    instanceLabel,
  }: {
    appId: string
    workspace: { id: string; name: string }
    canReconnect: boolean
    /** What the app's connection calls the credential's immutable host or environment. */
    instanceLabel?: string
  }
): IntegrationCredential | null {
  const shared = {
    id: credential.id,
    appId,
    description: credential.description ?? '',
    role: credential.status === 'pending' ? 'member' : (credential.role ?? 'member'),
    status: credential.needsReconnect ? 'needs_reauth' : 'active',
    scope: { kind: 'workspace', id: workspace.id, name: workspace.name },
    members: [],
  } satisfies Partial<IntegrationCredential>
  if (credential.type === 'env_workspace')
    return {
      ...shared,
      providerId: appId,
      type: 'secret',
      displayName: credential.envKey ?? credential.displayName,
      canReconnect: false,
    }
  if (!isAppCredentialType(credential.type) || !credential.providerId) return null
  return {
    ...shared,
    providerId: credential.providerId,
    type: credential.type,
    displayName: credential.displayName,
    instanceUrl: credential.instanceUrl,
    instanceLabel,
    expiresAt: credential.expiresAt,
    canReconnect,
    scope:
      credential.type === 'personal_token'
        ? { kind: 'personal', ownerId: credential.createdBy }
        : shared.scope,
  }
}

/**
 * A member's own organization account, which only its owner holds: the organization connects it
 * for Search and the assistant, and nobody else can be given access to it.
 */
export function toMemberAccountCredential(
  account: IntegrationAccount,
  { appId, providerId, viewerId }: { appId: string; providerId: string; viewerId: string }
): IntegrationCredential {
  return {
    id: account.id,
    appId,
    providerId,
    type: 'oauth',
    displayName: account.label,
    description: '',
    role: 'admin',
    status: account.status,
    canReconnect: account.canReconnect,
    scope: { kind: 'personal', ownerId: viewerId },
    members: [],
  }
}

/** A credential's grants as the access table reads them, keyed by the person they name. */
export function toCredentialMembers(
  members: readonly WorkspaceCredentialMember[]
): CredentialMember[] {
  return members.map((member) => {
    const name = member.userName || member.userEmail || member.userId
    return {
      id: member.userId,
      userId: member.userId,
      name,
      email: member.userEmail ?? undefined,
      src: member.userImage ?? undefined,
      role: member.role,
      roleSource: member.roleSource ?? 'explicit',
      explicitAdmin: member.explicitAdmin,
      status: member.status,
    }
  })
}

/** A person as the credential pages name them. */
export function toIntegrationPerson(user: {
  id: string
  name?: string | null
  email: string
  image?: string | null
}): IntegrationPerson {
  return {
    id: user.id,
    name: user.name || user.email,
    email: user.email,
    src: user.image ?? undefined,
  }
}

/** The workspace's people a credential can be shared with. */
export function toIntegrationPeople(users: readonly WorkspaceUser[]): IntegrationPerson[] {
  return users.map((user) => toIntegrationPerson({ ...user, id: user.userId }))
}

/**
 * The explicit grants an access edit proposes, for the operation that makes them the credential's
 * own. Inherited admins are not grants. The viewer revoking their own access is leaving, which its
 * own operation performs, so their grant stays in the list.
 */
export function credentialGrants(
  previous: readonly CredentialMember[],
  next: readonly CredentialMember[],
  viewerId: string
): { userId: string; role: CredentialMember['role'] }[] {
  return next.flatMap((member) => {
    if (member.roleSource !== 'explicit') return []
    if (member.status !== 'revoked') return [{ userId: member.userId, role: member.role }]
    const prior = previous.find((entry) => entry.userId === member.userId)
    return member.userId === viewerId && prior && prior.status !== 'revoked'
      ? [{ userId: member.userId, role: prior.role }]
      : []
  })
}
