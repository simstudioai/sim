import { useQuery } from '@tanstack/react-query'
import { getMeetingRecorder } from '@/lib/desktop/meetings'

const RECORDING_POLICY_STALE_TIME = 60 * 1000

const recordingPolicyKeys = {
  all: ['recording-policy'] as const,
  organization: (organizationId: string) => [...recordingPolicyKeys.all, organizationId] as const,
}

/** Whether this person may record an organization's meetings on this Mac; unknown elsewhere. */
export function useRecordingPolicy(organizationId: string) {
  // rq-lint-allow: it asks Sim Desktop on this Mac, which takes no signal
  return useQuery({
    queryKey: recordingPolicyKeys.organization(organizationId),
    queryFn: async () => (await getMeetingRecorder()?.getPolicy(organizationId)) ?? null,
    staleTime: RECORDING_POLICY_STALE_TIME,
  })
}
