import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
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

async function fetchMeetingSettings(organizationId: string, signal?: AbortSignal) {
  const { settings } = await requestJson(getMeetingSettingsContract, {
    params: { id: organizationId },
    signal,
  })
  return settings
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
    mutationFn: ({ organizationId, patch }: UpdateMeetingSettingsVariables) =>
      requestJson(updateMeetingSettingsContract, { params: { id: organizationId }, body: patch }),
    onSuccess: ({ settings }, { organizationId }) =>
      queryClient.setQueryData(meetingSettingsKeys.detail(organizationId), settings),
    onError: (_error, { organizationId }) =>
      queryClient.invalidateQueries({ queryKey: meetingSettingsKeys.detail(organizationId) }),
  })
}
