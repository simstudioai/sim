'use client'

import { ChipModal, ChipModalBody, ChipModalFooter, ChipModalHeader, OverflowText } from '@sim/emcn'
import type { RetryRunOutcome } from '@/lib/api/contracts/logs'

/** One retried run as the modal lists it: the run's outcome beside the label the list showed it under. */
export interface RetryResultRow {
  outcome: RetryRunOutcome
  workflowName: string
  startedAt: string
}

interface RetryResultsModalProps {
  results: RetryResultRow[] | null
  onClose: () => void
  onRetryFromStart: (runIds: string[]) => void
  isRetrying: boolean
}

/** What happened to one run, in the words the list row reads them. */
export function describeRetryOutcome(outcome: RetryRunOutcome): string {
  if (outcome.status === 'needs_start') return `${outcome.message} It can run again from the start.`
  if (outcome.status !== 'started') return outcome.message
  if (outcome.from.kind === 'start') return 'Retried from the start'
  const step = outcome.from.blockName ?? 'the failed step'
  return outcome.from.container
    ? `Retried from ${step}. The whole ${outcome.from.container} runs again.`
    : `Retried from ${step}`
}

/**
 * The result of a batch retry that did not start every run from its failed step: which
 * runs started, which can only run again from the start, and which cannot run again.
 * Starting over is never automatic, because it repeats everything the run already sent.
 */
export function RetryResultsModal({
  results,
  onClose,
  onRetryFromStart,
  isRetrying,
}: RetryResultsModalProps) {
  const rows = results ?? []
  const startedCount = rows.filter((row) => row.outcome.status === 'started').length
  const needsStartIds = rows
    .filter((row) => row.outcome.status === 'needs_start')
    .map((row) => row.outcome.runId)

  return (
    <ChipModal
      open={results !== null}
      onOpenChange={(open) => !open && onClose()}
      srTitle='Retry results'
      dismissDisabled={isRetrying}
    >
      <ChipModalHeader onClose={onClose}>
        {`Retried ${startedCount} of ${rows.length} runs`}
      </ChipModalHeader>
      <ChipModalBody>
        <ul className='flex flex-col gap-3 px-2'>
          {rows.map((row) => (
            <li key={row.outcome.runId} className='flex min-w-0 flex-col gap-0.5'>
              <div className='flex min-w-0 items-baseline gap-2'>
                <OverflowText
                  label={row.workflowName}
                  className='min-w-0 text-[var(--text-body)] text-small'
                />
                <span className='shrink-0 text-[var(--text-muted)] text-caption'>
                  {row.startedAt}
                </span>
              </div>
              <p
                className={
                  row.outcome.status === 'not_retried'
                    ? 'text-[var(--text-error)] text-caption'
                    : 'text-[var(--text-muted)] text-caption'
                }
              >
                {describeRetryOutcome(row.outcome)}
              </p>
            </li>
          ))}
        </ul>
      </ChipModalBody>
      {needsStartIds.length > 0 ? (
        <ChipModalFooter
          onCancel={onClose}
          cancelLabel='Close'
          cancelDisabled={isRetrying}
          defaultAction='none'
          primaryAction={{
            label: isRetrying ? 'Retrying...' : `Retry ${needsStartIds.length} from the start`,
            onClick: () => onRetryFromStart(needsStartIds),
            disabled: isRetrying,
          }}
        />
      ) : (
        <ChipModalFooter onCancel={onClose} cancelLabel='Close' defaultAction='dismiss' />
      )}
    </ChipModal>
  )
}
