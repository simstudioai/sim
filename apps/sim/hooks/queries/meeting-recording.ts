import { useQuery } from '@tanstack/react-query'
import { useSession } from '@/lib/auth/client'
import { getMeetingRecorder } from '@/lib/desktop/meetings'

const RECORDING_POLICY_STALE_TIME = 60 * 1000

const recordingPolicyKeys = {
  all: ['recording-policy'] as const,
  policy: (userId: string, organizationId: string) =>
    [...recordingPolicyKeys.all, userId, organizationId] as const,
}

/** Whether this person may record an organization's meetings on this Mac; unknown elsewhere. */
export function useRecordingPolicy(organizationId: string) {
  const { data: session } = useSession()
  const userId = session?.user?.id ?? ''
  // rq-lint-allow: it asks Sim Desktop on this Mac, which takes no signal
  return useQuery({
    queryKey: recordingPolicyKeys.policy(userId, organizationId),
    enabled: userId !== '',
    queryFn: async () => (await getMeetingRecorder()?.getPolicy(organizationId)) ?? null,
    staleTime: RECORDING_POLICY_STALE_TIME,
  })
}
