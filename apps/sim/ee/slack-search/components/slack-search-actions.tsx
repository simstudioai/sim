'use client'

import { Chip, ChipLink } from '@sim/emcn'
import { QueryLoadError } from '@/components/resource-states'
import { toastError } from '@/lib/api/client/error-toast'
import {
  useRetrySlackSearchOnboarding,
  useSlackSearchOnboarding,
} from '@/ee/slack-search/hooks/slack-search-onboarding'
import { slackSearchOnboardingPath } from '@/ee/slack-search/lib/onboarding'

interface SlackSearchActionsProps {
  organizationId: string
  token: string
  userId: string
}

/** Slack adds only thread return and retry actions to the ordinary integrations page. */
export function SlackSearchActions({ organizationId, token, userId }: SlackSearchActionsProps) {
  const status = useSlackSearchOnboarding(token, userId)
  const retry = useRetrySlackSearchOnboarding(userId)
  if (status.isPending) return null
  if (status.isError)
    return <QueryLoadError query={status} fallback="Couldn't check the Slack connection" />
  const data = status.data
  if (!('organizationId' in data) || data.organizationId !== organizationId)
    return <ChipLink href={slackSearchOnboardingPath(token)}>Finish Slack setup</ChipLink>
  const retried = data.status === 'retried' || retry.isSuccess
  return (
    <div className='flex flex-wrap items-center gap-1.5'>
      {!retried &&
        (data.status === 'ready' ? (
          <Chip
            disabled={retry.isPending}
            onClick={() =>
              retry.mutate(
                { token },
                { onError: (error) => toastError("Couldn't retry the question in Slack", error) }
              )
            }
          >
            {retry.isPending ? 'Queuing…' : 'Retry question in Slack'}
          </Chip>
        ) : (
          <Chip disabled={status.isFetching} onClick={() => void status.refetch()}>
            {status.isFetching ? 'Checking…' : 'Check connection'}
          </Chip>
        ))}
      <ChipLink href={data.slackUrl} referrerPolicy='no-referrer'>
        Return to Slack
      </ChipLink>
    </div>
  )
}
