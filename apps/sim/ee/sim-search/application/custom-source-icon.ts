import type { Principal } from '@sim/auth/principal'
import { organizationMcpSource, uploadSession } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import type { OrganizationMembershipContext } from '@/lib/core/application/organization-authorization'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import { defineOrganizationAccountsUseCase } from '@/lib/credential-groups/application/organization-accounts'
import { organizationLogoUploadResult } from '@/lib/uploads/contexts/organization-logo/application'
import { assertSearchSourceIconBinding } from '@/lib/uploads/contexts/search-source-icon/binding'
import { createUploadSession, type UploadSessionRecord } from '@/lib/uploads/upload-session/service'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import { auditCustomSource } from '@/ee/sim-search/application/custom-sources'
import { loadCustomSource, withLockedCustomSource } from '@/ee/sim-search/lib/custom-sources/store'

interface SourceInput {
  organizationId: string
  sourceId: string
}
interface Execution<I> {
  input: I
  context: OrganizationMembershipContext
}

/** Every step of an upload checks again that the person is an admin and the source exists. */
// audit-exempt: checks access only; registering the finished icon is audited
const authorizeIconChange = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.setIcon,
  async execute({ input, context }: Execution<SourceInput>) {
    await loadCustomSource(context.organizationId, input.sourceId)
    return { userId: context.userId }
  },
})

export async function createCustomSourceIconUpload(
  principal: Principal,
  input: SourceInput & { name: string; contentType: string; size: number; localOrigin: string }
) {
  const { organizationId, sourceId } = input
  const { userId } = await authorizeIconChange.execute({
    principal,
    input: { organizationId, sourceId },
  })
  return createUploadSession({
    purpose: 'search_source_icon',
    principal,
    organizationId,
    sourceId,
    userId,
    fileName: input.name,
    contentType: input.contentType,
    fileSize: input.size,
    localOrigin: input.localOrigin,
  })
}

export async function authorizeCustomSourceIconControl(
  principal: Principal,
  session: UploadSessionRecord
): Promise<void> {
  await authorizeIconChange.execute({
    principal,
    input: assertSearchSourceIconBinding(session, principal),
  })
}

/** Saves the icon with the upload's completion marker, so a retry cannot restore an old icon. */
const saveIcon = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.setIcon,
  execute: ({ input, context }: Execution<SourceInput & { session: UploadSessionRecord }>) =>
    withLockedCustomSource(
      context.organizationId,
      context.userId,
      input.sourceId,
      async (tx, source) => {
        const { session } = input
        const { path } = organizationLogoUploadResult(session)
        const [current] = await tx
          .select({ completedFileId: uploadSession.completedFileId, status: uploadSession.status })
          .from(uploadSession)
          .where(
            and(eq(uploadSession.id, session.id), eq(uploadSession.finalKey, session.finalKey))
          )
          .for('update')
        if (!current) throw new OrchestrationError('not_found', 'Upload session not found')
        if (current.completedFileId) return null
        if (current.status !== 'finalizing')
          throw new OrchestrationError('conflict', 'Upload session is not ready for finalization')
        const now = new Date()
        await tx
          .update(organizationMcpSource)
          .set({ iconUrl: path, updatedAt: now })
          .where(eq(organizationMcpSource.id, source.id))
        await tx
          .update(uploadSession)
          .set({
            completedFileId: session.id,
            metadata: { ...session.metadata, searchSourceIconPath: path },
            updatedAt: now,
          })
          .where(eq(uploadSession.id, session.id))
        return { groupId: source.groupId, name: source.name }
      }
    ),
  projectAudit: (source) =>
    source && auditCustomSource(source, `Changed the icon of the custom source ${source.name}`),
})

export async function finalizeCustomSourceIconUpload(
  principal: Principal,
  session: UploadSessionRecord,
  request: OrchestrationRequestContext
) {
  await saveIcon.execute({
    principal,
    input: { ...assertSearchSourceIconBinding(session, principal), session },
    request,
  })
  return { value: organizationLogoUploadResult(session), completedFileId: session.id }
}

/** The upload cleanup deletes the file once no source uses it. */
export const removeOrganizationCustomSourceIcon = defineOrganizationAccountsUseCase({
  operation: customSourceOperations.setIcon,
  execute: ({ input, context }: Execution<SourceInput>) =>
    withLockedCustomSource(
      context.organizationId,
      context.userId,
      input.sourceId,
      async (tx, source) => {
        if (!source.iconUrl) return null
        await tx
          .update(organizationMcpSource)
          .set({ iconUrl: null, updatedAt: new Date() })
          .where(eq(organizationMcpSource.id, source.id))
        return { groupId: source.groupId, name: source.name }
      }
    ),
  projectAudit: (source) =>
    source && auditCustomSource(source, `Removed the icon of the custom source ${source.name}`),
})
