import { getErrorMessage } from '@sim/utils/errors'
import type { UpdateMeetingSettingsBody } from '@/lib/api/contracts/meeting-settings'
import { toast } from '@/lib/toast/sink'
import { useMeetingSettings, useUpdateMeetingSettings } from '@/hooks/queries/meeting-settings'

/** An organization's meeting settings, and saving a change to one of them. */
export function useOrganizationMeetingSettings(organizationId: string) {
  const query = useMeetingSettings(organizationId)
  const update = useUpdateMeetingSettings()
  const save = async (patch: UpdateMeetingSettingsBody) => {
    try {
      await update.mutateAsync({ organizationId, patch })
    } catch (error) {
      toast.error(getErrorMessage(error, "Couldn't save meeting settings"))
    }
  }
  return {
    settings: query.data,
    error: query.error,
    retry: () => void query.refetch(),
    saving: update.isPending,
    save,
  }
}
