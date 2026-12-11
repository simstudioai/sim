import { AuditAction, AuditResourceType } from '@sim/audit'
import type { UpdateMeetingSettingsBody } from '@/lib/api/contracts/meeting-settings'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { requireMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { loadMeetingSettings, updateMeetingSettings } from '@/lib/meetings/settings'

interface OrganizationInput {
  organizationId: string
}

const requireEnabled = <I extends OrganizationInput>({ input }: OrganizationUseCaseContext<I>) =>
  requireMeetingsEnabled(input.organizationId)

export const getMeetingSettings = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.readSettings,
  authorizeResource: requireEnabled,
  async execute({ input }: OrganizationUseCaseContext<OrganizationInput>) {
    return loadMeetingSettings(input.organizationId)
  },
})

export const saveMeetingSettings = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.updateSettings,
  authorizeResource: requireEnabled,
  async execute({
    input,
  }: OrganizationUseCaseContext<OrganizationInput & { patch: UpdateMeetingSettingsBody }>) {
    return updateMeetingSettings(input.organizationId, input.patch)
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORGANIZATION_UPDATED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    resourceName: result.organizationName,
    description: 'Updated meeting settings',
    metadata: { changes: input.patch },
  }),
})

/** What a member's recorder must do before it starts, for members who may record. */
export const getMeetingRecordingPolicy = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.readRecordingPolicy,
  authorizeResource: requireEnabled,
  async execute({ input }: OrganizationUseCaseContext<OrganizationInput>) {
    const { consentReminder } = await loadMeetingSettings(input.organizationId)
    return { consentReminder }
  },
})
