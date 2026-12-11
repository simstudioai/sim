import { AuditAction, AuditResourceType } from '@sim/audit'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { recordUseCaseAuditTx } from '@/lib/core/application/authorized-workspace-use-case'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { requireMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { sendShareEmails } from '@/lib/meetings/share-email'
import * as shares from '@/lib/meetings/shares'
import { requireOrganizationMemberDirectory } from '@/lib/organizations/application/reads'

interface MeetingInput {
  organizationId: string
  meetingId: string
}
interface ShareInput extends MeetingInput {
  userIds: string[]
}
interface PersonInput extends MeetingInput {
  userId: string
}

const requireEnabled = <I extends MeetingInput>({ input }: OrganizationUseCaseContext<I>) =>
  requireMeetingsEnabled(input.organizationId)

/** Leaves out the meeting's title: admins read the audit log but cannot open meetings. */
function auditShare(shared: boolean, meetingId: string, targetUserId: string) {
  return {
    action: shared ? AuditAction.MEETING_SHARED : AuditAction.MEETING_UNSHARED,
    resourceType: AuditResourceType.MEETING,
    resourceId: meetingId,
    description: shared ? 'Shared a meeting' : 'Stopped sharing a meeting',
    metadata: { targetUserId },
  }
}

export const listMeetingShares = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.listShares,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<MeetingInput>) {
    return { people: await shares.listShares(context, input.meetingId) }
  },
})

export const shareMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.share,
  /** The answer names people, so sharing takes the right to look them up. */
  async authorizeResource({ input, context }: OrganizationUseCaseContext<ShareInput>) {
    await requireMeetingsEnabled(input.organizationId)
    await requireOrganizationMemberDirectory(input.organizationId, context.role)
  },
  async execute({ principal, request, input, context }: OrganizationUseCaseContext<ShareInput>) {
    const { people, added } = await shares.shareMeeting(context, input, (tx, userId) =>
      recordUseCaseAuditTx(
        tx,
        {
          operation: meetingOperations.share,
          organizationId: input.organizationId,
          principal,
          request,
        },
        auditShare(true, input.meetingId, userId)
      )
    )
    const emailFailedFor = await sendShareEmails(context, input.meetingId, added)
    return { people, emailFailedFor }
  },
})

export const unshareMeeting = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.unshare,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<PersonInput>) {
    return { removed: await shares.unshareMeeting(context, input) }
  },
  projectAudit: ({ input, result }) =>
    result.removed ? auditShare(false, input.meetingId, input.userId) : [],
})

export const resendMeetingShareEmail = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.resendShareEmail,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<PersonInput>) {
    const person = await shares.getSharedPerson(context, input)
    const failed = await sendShareEmails(context, input.meetingId, [person])
    return { sent: failed.length === 0 }
  },
})
