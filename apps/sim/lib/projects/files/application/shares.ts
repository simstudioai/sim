import { AuditAction, AuditResourceType } from '@sim/audit'
import { type Principal, requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { CAPABILITY_RULES, refuseCapability } from '@/lib/permission-groups/capabilities'
import { requireCapabilityAllowed } from '@/lib/permission-groups/capability-assertions'
import { resolvePermissionGroupAccess } from '@/lib/permission-groups/config-scope.server'
import { isRefused, type PermissionAccess } from '@/lib/permission-groups/exemption-use.server'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import { getUserPermissionAccessForOrganization } from '@/lib/permission-groups/resolve.server'
import type {
  ProjectFileAuthorizationContext,
  ProjectFileTarget,
} from '@/lib/projects/files/application/authorization'
import { defineAuthorizedProjectFileUseCase } from '@/lib/projects/files/application/authorized-use-case'
import { projectFileOperations } from '@/lib/projects/files/application/operations'
import {
  type FileShareUpdate,
  getOwnedFileShare,
  ShareValidationError,
  upsertOwnedFileShare,
} from '@/lib/public-shares/manager'

interface ShareTarget extends ProjectFileTarget {
  fileId: string
}
interface UpdateShareInput extends ShareTarget, Omit<FileShareUpdate, 'fileId' | 'userId'> {}

interface ProjectFileSharePolicy {
  canPublish: boolean
  allowedAuthTypes: NonNullable<FileShareUpdate['authType']>[]
}

/** The caller's access in every environment that decides whether the file may be shared. */
async function resolveShareAccess(
  principal: Principal,
  context: ProjectFileAuthorizationContext,
  tx: DbTransaction
): Promise<PermissionAccess[]> {
  const userId = requirePrincipalSubjectUserId(principal)
  const accesses: PermissionAccess[] = []
  for (const workspaceId of context.visibleWorkspaceIds) {
    accesses.push(
      await resolvePermissionGroupAccess(
        userId,
        workspaceId,
        context.organizationId,
        { grants: principalHoldsGrants(principal, userId) },
        tx
      )
    )
  }
  if (accesses.length === 0 && context.organizationId)
    accesses.push(
      await getUserPermissionAccessForOrganization(
        context.organizationId,
        principalHoldsGrants(principal, userId) ? userId : null,
        tx
      )
    )
  return accesses
}

function projectSharePolicy(accesses: PermissionAccess[]): ProjectFileSharePolicy {
  const modes = ['public', 'password', 'email', 'sso'] as const
  return {
    canPublish: accesses.every(
      ({ config }) => !config || !CAPABILITY_RULES['file_share.publish'].deniedBy(config)
    ),
    allowedAuthTypes: modes.filter((mode) =>
      accesses.every(
        ({ config }) => !config || !CAPABILITY_RULES['file_share.auth_mode'].deniedBy(config, mode)
      )
    ),
  }
}

export const getProjectFileShare = defineAuthorizedProjectFileUseCase<
  typeof projectFileOperations.readShare,
  ShareTarget,
  {
    share: Awaited<ReturnType<typeof getOwnedFileShare>>
    policy: ProjectFileSharePolicy
    capabilities: { canRead: true; canWrite: boolean }
  }
>({
  operation: projectFileOperations.readShare,
  async execute({
    principal,
    input,
    context,
    tx,
  }: {
    principal: Principal
    input: ShareTarget
    context: ProjectFileAuthorizationContext
    tx: DbTransaction
  }) {
    return {
      share: await getOwnedFileShare(tx, context.owner, input.fileId),
      policy: projectSharePolicy(await resolveShareAccess(principal, context, tx)),
      capabilities: { canRead: true, canWrite: context.canWrite },
    }
  },
})

export const updateProjectFileShare = defineAuthorizedProjectFileUseCase<
  typeof projectFileOperations.updateShare,
  UpdateShareInput,
  { share: Awaited<ReturnType<typeof upsertOwnedFileShare>> }
>({
  operation: projectFileOperations.updateShare,
  invalidatesFileList: ({ result }) => result.share !== null,
  async execute({
    principal,
    input,
    context,
    tx,
  }: {
    principal: Principal
    input: UpdateShareInput
    context: ProjectFileAuthorizationContext
    tx: DbTransaction
  }) {
    const existing = await getOwnedFileShare(tx, context.owner, input.fileId)
    const effectiveAuthType = input.authType ?? existing?.authType ?? 'public'
    if (input.isActive) {
      const accesses = await resolveShareAccess(principal, context, tx)
      // permission-group-enforced: file_share.publish — the read projection and write gate share every applicable environment policy.
      for (const access of accesses) requireCapabilityAllowed('file_share.publish', access)
      // permission-group-enforced: file_share.auth_mode — only the intersection of applicable modes may be published.
      for (const access of accesses) {
        const refused = isRefused(access, 'file_share.auth_mode', (config) =>
          CAPABILITY_RULES['file_share.auth_mode'].deniedBy(config, effectiveAuthType)
        )
        if (refused) refuseCapability('file_share.auth_mode')
      }
    }

    try {
      return {
        share: await upsertOwnedFileShare(tx, context.owner, {
          ...input,
          authType: effectiveAuthType,
          userId: requirePrincipalSubjectUserId(principal),
        }),
      }
    } catch (error) {
      if (error instanceof ShareValidationError)
        throw new OrchestrationError('validation', error.message)
      throw error
    }
  },
  projectAudit: ({ input, context }) => ({
    action: input.isActive ? AuditAction.FILE_SHARED : AuditAction.FILE_SHARE_DISABLED,
    resourceType: AuditResourceType.FILE,
    resourceId: input.fileId,
    resourceName: context.file?.originalName,
    description: `${input.isActive ? 'Enabled' : 'Disabled'} public share for Project file`,
    metadata: { projectId: context.projectId },
  }),
})
