'use client'

import { Button } from '@sim/emcn/button'
import { FailureNotice } from '@sim/emcn/status'
import { useSlackSearchHandoff } from '@/app/(product)/_lib/data/integration-handoff'
import styles from '@/app/(product)/o/[organizationId]/connect/_components/slack-search-actions/slack-search-actions.module.css'

interface SlackSearchActionsProps {
  organizationId: string
  token: string
  userId: string
}

/** Slack adds only thread return and retry actions to the ordinary Connect page. */
export function SlackSearchActions({ organizationId, token, userId }: SlackSearchActionsProps) {
  const handoff = useSlackSearchHandoff(organizationId, token, userId)
  if (handoff.stage === 'unread')
    return handoff.error ? <FailureNotice message={handoff.error} /> : null
  if (handoff.stage === 'elsewhere')
    return (
      <div className={styles.handoff}>
        <Button iconLeft='I030' href={handoff.finishHref}>
          Finish Slack setup
        </Button>
      </div>
    )
  return (
    <div className={styles.handoff}>
      {!handoff.retried &&
        (handoff.ready ? (
          <Button
            iconLeft='I065'
            variant='primary'
            disabled={handoff.retrying}
            onClick={handoff.retry}
          >
            Retry question in Slack
          </Button>
        ) : (
          <Button iconLeft='I072' disabled={handoff.checking} onClick={handoff.check}>
            Check connection
          </Button>
        ))}
      <Button
        iconLeft='I030'
        variant={handoff.retried ? 'primary' : 'outline'}
        href={handoff.slackUrl}
      >
        Return to Slack
      </Button>
      {handoff.retryError && (
        <FailureNotice
          message={handoff.retryError}
          retrying={handoff.retrying}
          onRetry={handoff.retry}
        />
      )}
      {handoff.checkError && (
        <FailureNotice
          message={handoff.checkError}
          retrying={handoff.checking}
          onRetry={handoff.check}
        />
      )}
    </div>
  )
}
