import { AuditAction, AuditResourceType } from '@sim/audit'
import type { CallNotice, UpdateMeetingSettingsBody } from '@/lib/api/contracts/meeting-settings'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { type OrganizationInput, requireEnabled } from '@/lib/meetings/application/inputs'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { canPostCallNotice } from '@/lib/meetings/feature-flag'
import { mayRefine } from '@/lib/meetings/refine/gate'
import {
  loadMeetingSettings,
  type MeetingSettingsRead,
  updateMeetingSettings,
} from '@/lib/meetings/settings'

/** The notice as it applies: where posting it may not be chosen, a saved `post` reminds. */
const noticeInEffect = (callNotice: CallNotice, canPostNotice: boolean): CallNotice =>
  callNotice === 'post' && !canPostNotice ? 'remind' : callNotice

function presentable(settings: MeetingSettingsRead, canPostNotice: boolean) {
  const callNotice = noticeInEffect(settings.callNotice, canPostNotice)
  return {
    settings: { ...settings, callNotice, consentReminder: callNotice !== 'off' },
    canPostNotice,
  }
}

export const getMeetingSettings = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.readSettings,
  authorizeResource: requireEnabled,
  async execute({ input }: OrganizationUseCaseContext<OrganizationInput>) {
    const [settings, canPostNotice] = await Promise.all([
      loadMeetingSettings(input.organizationId),
      canPostCallNotice(input.organizationId),
    ])
    return presentable(settings, canPostNotice)
  },
})

export const saveMeetingSettings = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.updateSettings,
  authorizeResource: requireEnabled,
  async execute({
    input,
  }: OrganizationUseCaseContext<OrganizationInput & { patch: UpdateMeetingSettingsBody }>) {
    const { organizationId, patch } = input
    const canPostNotice = await canPostCallNotice(organizationId)
    if (patch.callNotice === 'post' && !canPostNotice) {
      throw new OrchestrationError('validation', 'Posting the notice is not available')
    }
    const { organizationName, settings } = await updateMeetingSettings(organizationId, patch)
    return { organizationName, ...presentable(settings, canPostNotice) }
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
  async execute({ input, context }: OrganizationUseCaseContext<OrganizationInput>) {
    const [settings, keepsAudio] = await Promise.all([
      loadMeetingSettings(input.organizationId),
      mayRefine(context),
    ])
    const callNotice = noticeInEffect(
      settings.callNotice,
      settings.callNotice === 'post' && (await canPostCallNotice(input.organizationId))
    )
    return { callNotice, consentReminder: callNotice !== 'off', keepsAudio }
  },
})
