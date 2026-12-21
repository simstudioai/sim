'use client'

import { Chip, ChipLink } from '@sim/emcn'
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
    return (
      <p role='alert' className='text-caption text-[var(--text-error)]'>
        {status.error.message}
      </p>
    )
  const data = status.data
  if (!('organizationId' in data) || data.organizationId !== organizationId)
    return <ChipLink href={slackSearchOnboardingPath(token)}>Finish Slack setup</ChipLink>
  const retried = data.status === 'retried' || retry.isSuccess
  return (
    <div className='flex flex-wrap items-center gap-1.5'>
      {!retried &&
        (data.status === 'ready' ? (
          <Chip
            variant='primary'
            disabled={retry.isPending}
            onClick={() => retry.mutate({ token })}
          >
            {retry.isPending ? 'Queuing' : 'Retry question in Slack'}
          </Chip>
        ) : (
          <Chip disabled={status.isFetching} onClick={() => void status.refetch()}>
            {status.isFetching ? 'Checking' : 'Check connection'}
          </Chip>
        ))}
      <ChipLink
        variant={retried ? 'primary' : undefined}
        href={data.slackUrl}
        referrerPolicy='no-referrer'
      >
        Return to Slack
      </ChipLink>
      {retry.isError && (
        <p role='alert' className='text-caption text-[var(--text-error)]'>
          {retry.error.message}
        </p>
      )}
    </div>
  )
}
