'use client'

import { useSyncExternalStore } from 'react'
import { Chip, OverflowText } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { toastError } from '@/lib/api/client/error-toast'
import {
  answerWaitForUser,
  isWaitForUserAnswered,
  readWaitForUserOutcome,
  subscribeWaitForUserAnswers,
} from '@/lib/mothership/tools/wait-for-user'
import { InteractionCard } from '@/app/workspace/[workspaceId]/home/components/message-content/components/interaction-card'

const logger = createLogger('WaitForUserCard')

/** How the wait ended: the user's own reply when they answered in chat. */
function recap(output: unknown): string | null {
  const outcome = readWaitForUserOutcome(output)
  if (outcome?.outcome === 'message') return outcome.userMessage
  if (outcome?.outcome === 'timeout') return 'No response'
  return outcome ? 'Done' : null
}

interface WaitForUserCardProps {
  toolCallId: string
  reason: string
  /** Still waiting; otherwise the card recaps how the wait ended. */
  waiting: boolean
  /** The tool result that ended the wait; absent while waiting. */
  output?: unknown
}

/**
 * The agent's reason for waiting on the user, with the Done button that ends the wait. A plain
 * chat message (no attachments or mentions) ends it too (see `useChat`), so the button is the
 * only control here.
 */
export function WaitForUserCard({ toolCallId, reason, waiting, output }: WaitForUserCardProps) {
  const answered = useSyncExternalStore(
    subscribeWaitForUserAnswers,
    () => isWaitForUserAnswered(toolCallId),
    () => false
  )
  const settled = waiting ? null : recap(output)

  const finish = async () => {
    try {
      await answerWaitForUser(toolCallId, { answer: 'done' })
    } catch (error) {
      logger.warn('Failed to finish the wait for the user', { toolCallId, error })
      toastError("Couldn't tell Sim you're done", error)
    }
  }

  return (
    <InteractionCard
      title={reason}
      actions={
        waiting ? (
          <Chip
            variant='primary'
            disabled={answered}
            disabledReason='Waiting for Sim to continue'
            onClick={() => void finish()}
          >
            Done
          </Chip>
        ) : settled ? (
          <OverflowText label={settled} className='max-w-[50%] text-sm text-[var(--text-muted)]' />
        ) : null
      }
    >
      {null}
    </InteractionCard>
  )
}
