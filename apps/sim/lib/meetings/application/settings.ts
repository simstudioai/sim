import { AuditAction, AuditResourceType } from '@sim/audit'
import type { UpdateMeetingSettingsBody } from '@/lib/api/contracts/meeting-settings'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { type OrganizationInput, requireEnabled } from '@/lib/meetings/application/inputs'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { isBatchRefinementAvailable } from '@/lib/meetings/refine/availability'
import { loadMeetingSettings, updateMeetingSettings } from '@/lib/meetings/settings'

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
    const { consentReminder, transcriptRefinement } = await loadMeetingSettings(
      input.organizationId
    )
    return { consentReminder, keepsAudio: transcriptRefinement && isBatchRefinementAvailable() }
  },
})
