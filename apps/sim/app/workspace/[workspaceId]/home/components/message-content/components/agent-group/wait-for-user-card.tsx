'use client'

import { useState } from 'react'
import { Chip, cn, OverflowText, toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { QUIET_TEXT_CLASS } from '@/components/ui/activity-status'
import { answerWaitForUser, readWaitForUserOutcome } from '@/lib/mothership/tools/wait-for-user'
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
  output: unknown
}

/**
 * The agent's reason for waiting on the user, with the Done button that ends the wait. A plain
 * chat message (no attachments or mentions) ends it too (see `useChat`), so the button is the
 * only control here.
 */
export function WaitForUserCard({ toolCallId, reason, waiting, output }: WaitForUserCardProps) {
  const [sending, setSending] = useState(false)
  const settled = waiting ? null : recap(output)

  const finish = async () => {
    setSending(true)
    try {
      await answerWaitForUser(toolCallId, { answer: 'done' })
    } catch (error) {
      logger.warn('Failed to finish the wait for the user', { toolCallId, error })
      toast.error('Failed to tell Sim you are done. Try again.')
      setSending(false)
    }
  }

  return (
    <InteractionCard
      title={reason}
      actions={
        waiting ? (
          <Chip
            type='button'
            variant='primary'
            size='sm'
            disabled={sending}
            onClick={() => void finish()}
          >
            Done
          </Chip>
        ) : settled ? (
          <OverflowText
            label={settled}
            className={cn('max-w-[50%] text-sm leading-5', QUIET_TEXT_CLASS)}
          />
        ) : null
      }
    >
      {null}
    </InteractionCard>
  )
}
