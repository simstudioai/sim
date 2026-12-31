import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import type { ContractJsonResponse } from '@/lib/api/contracts'
import {
  type CallNotice,
  getMeetingSettingsContract,
  type UpdateMeetingSettingsBody,
  updateMeetingSettingsContract,
} from '@/lib/api/contracts/meeting-settings'

const MEETING_SETTINGS_STALE_TIME = 60 * 1000

const meetingSettingsKeys = {
  all: ['meeting-settings'] as const,
  details: () => [...meetingSettingsKeys.all, 'detail'] as const,
  detail: (organizationId: string) => [...meetingSettingsKeys.details(), organizationId] as const,
}

/** The settings as this page shows them, from a Sim before the choice of notice too. */
function readSettings({
  settings,
  canPostNotice,
}: ContractJsonResponse<typeof getMeetingSettingsContract>) {
  const { consentReminder, ...rest } = settings
  const callNotice: CallNotice = settings.callNotice ?? (consentReminder ? 'remind' : 'off')
  return {
    settings: { ...rest, callNotice },
    canPostNotice: canPostNotice ?? false,
    /** A Sim before `callNotice` refuses it in a save, and takes `consentReminder` instead. */
    takesCallNotice: settings.callNotice !== undefined,
  }
}

async function fetchMeetingSettings(organizationId: string, signal?: AbortSignal) {
  return readSettings(
    await requestJson(getMeetingSettingsContract, { params: { id: organizationId }, signal })
  )
}

export function useMeetingSettings(organizationId: string) {
  return useQuery({
    queryKey: meetingSettingsKeys.detail(organizationId),
    queryFn: ({ signal }) => fetchMeetingSettings(organizationId, signal),
    staleTime: MEETING_SETTINGS_STALE_TIME,
  })
}

interface UpdateMeetingSettingsVariables {
  organizationId: string
  patch: UpdateMeetingSettingsBody
}

export function useUpdateMeetingSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ organizationId, patch }: UpdateMeetingSettingsVariables) => {
      const shown = queryClient.getQueryData<ReturnType<typeof readSettings>>(
        meetingSettingsKeys.detail(organizationId)
      )
      const { callNotice, ...rest } = patch
      const body =
        callNotice && shown?.takesCallNotice === false
          ? { ...rest, consentReminder: callNotice !== 'off' }
          : patch
      return requestJson(updateMeetingSettingsContract, { params: { id: organizationId }, body })
    },
    onSuccess: async (saved, { organizationId }) => {
      const queryKey = meetingSettingsKeys.detail(organizationId)
      /** An older read still under way must not land on top of what was just saved. */
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, readSettings(saved))
    },
    onError: (_error, { organizationId }) =>
      queryClient.invalidateQueries({ queryKey: meetingSettingsKeys.detail(organizationId) }),
  })
}
