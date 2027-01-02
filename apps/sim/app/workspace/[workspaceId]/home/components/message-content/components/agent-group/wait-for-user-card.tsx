'use client'

import { useState, useSyncExternalStore } from 'react'
import { Chip, OverflowText, toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { toastError } from '@/lib/api/client/error-toast'
import {
  answerWaitForUser,
  isWaitForUserAnswered,
  readWaitForUserOutcome,
  subscribeWaitForUserAnswers,
} from '@/lib/mothership/tools/wait-for-user'
import { requestTerminalFocus } from '@/lib/terminal/focus'
import { terminalResourceId } from '@/lib/terminal/resource-id'
import {
  finishTerminalHandoff,
  isTerminalAvailable,
  switchTerminal,
} from '@/lib/terminal/transport'
import { useChatSurface } from '@/app/workspace/[workspaceId]/home/components/chat-surface-context'
import { InteractionCard } from '@/app/workspace/[workspaceId]/home/components/message-content/components/interaction-card'

const logger = createLogger('WaitForUserCard')

/** How the wait ended: the user's own reply when they answered in chat. */
function recap(output: unknown): string | null {
  const outcome = readWaitForUserOutcome(output)
  if (outcome?.outcome === 'message') return outcome.userMessage
  if (outcome?.outcome === 'timeout') return 'No response'
  return outcome ? 'Done' : null
}

interface HandoffCardProps {
  /** What the user has to do, as the agent put it. */
  title: string
  /** Still waiting; otherwise the card recaps how the wait ended. */
  waiting: boolean
  /** How the wait ended, shown once it has. */
  recap: string | null
  /** Ends the wait; disabled once it has been sent. */
  onDone: () => void
  doneSent: boolean
  /** A secondary action that takes the user to where the work is. */
  reveal?: { label: string; onClick: () => void }
}

/**
 * The one card for a turn that waits on the user: the agent's reason, a Done that hands control
 * back, and, where the work happens in a panel, a way to get there. Once the wait ends it recaps
 * the outcome in place.
 */
function HandoffCard({ title, waiting, recap, onDone, doneSent, reveal }: HandoffCardProps) {
  return (
    <InteractionCard
      title={title}
      actions={
        waiting ? (
          <>
            {reveal && <Chip onClick={reveal.onClick}>{reveal.label}</Chip>}
            <Chip
              variant='primary'
              disabled={doneSent}
              disabledReason='Waiting for Sim to continue'
              onClick={onDone}
            >
              Done
            </Chip>
          </>
        ) : recap ? (
          <OverflowText label={recap} className='max-w-[50%] text-sm text-[var(--text-muted)]' />
        ) : null
      }
    >
      {null}
    </InteractionCard>
  )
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

  const finish = async () => {
    try {
      await answerWaitForUser(toolCallId, { answer: 'done' })
    } catch (error) {
      logger.warn('Failed to finish the wait for the user', { toolCallId, error })
      toastError("Couldn't mark as done", error)
    }
  }

  return (
    <HandoffCard
      title={reason}
      waiting={waiting}
      recap={waiting ? null : recap(output)}
      onDone={() => void finish()}
      doneSent={answered}
    />
  )
}

interface TerminalHandoffCardProps {
  terminalId: string
  reason: string
  waiting: boolean
}

/**
 * A terminal handoff: a command waits on a prompt only the user can answer (a password, a
 * confirmation). Open terminal opens the panel on that shell's tab and gives it the keyboard; Done
 * hands control back. Both act on the chat the user is looking at, which is the one whose shell is
 * waiting.
 */
export function TerminalHandoffCard({ terminalId, reason, waiting }: TerminalHandoffCardProps) {
  const [handedBack, setHandedBack] = useState(false)
  const { onShowResource } = useChatSurface()

  /** The shell may have closed while the card waited, so its tab opens only once it switched. */
  const openTerminal = async () => {
    try {
      await switchTerminal(terminalId)
    } catch {
      toast.error("Couldn't open terminal")
      return
    }
    onShowResource?.({ type: 'terminal', id: terminalResourceId(terminalId), title: 'Terminal' })
    requestTerminalFocus(terminalId)
  }
  // Outside the desktop app there is no shell to hand back; history still recaps.
  if (waiting && !isTerminalAvailable()) return null

  return (
    <HandoffCard
      title={reason || 'Finish in the terminal'}
      waiting={waiting}
      recap='Done'
      onDone={() => {
        setHandedBack(true)
        finishTerminalHandoff(terminalId)
      }}
      doneSent={handedBack}
      reveal={{
        label: 'Open terminal',
        onClick: () => void openTerminal(),
      }}
    />
  )
}
