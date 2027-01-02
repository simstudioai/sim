'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { isBrowserToolName } from '@sim/browser-protocol'
import {
  ChevronDown,
  Chip,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  OverflowText,
  ShieldCheck,
  toast,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { useQueryClient } from '@tanstack/react-query'
import {
  ACTIVITY_ICON_SLOT_CLASS,
  ACTIVITY_ROW_CLASS,
  ActivityTextColumn,
} from '@/components/ui/activity-status'
import { ScrollableValue } from '@/components/ui/scrollable-value'
import { requestJson } from '@/lib/api/client/request'
import { countLabel } from '@/lib/core/utils/count-label'
import { copilotToolPermissionContract } from '@/lib/api/contracts/copilot'
import { toolApprovalFields } from '@/lib/mothership/tools/approval'
import { InteractionCard } from '@/app/workspace/[workspaceId]/home/components/message-content/components/interaction-card'
import { generalSettingsKeys } from '@/hooks/queries/current-user-data'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useToolPermissionStore } from '@/stores/tool-permission/store'

const SAVING_CHOICE_REASON = 'Saving your choice'

const logger = createLogger('ToolPermissionCard')

type Decision = 'allow' | 'allow_chat' | 'always_allow' | 'skip'

interface ToolPermissionCardProps {
  toolCallId: string
  toolName: string
  /** What the call does, worked out from its tool and arguments, never the model's words. */
  displayTitle: string
  params?: Record<string, unknown>
}

/**
 * A decision the server will never accept, however many times we resend it:
 * the tool call is unknown to it, or the permissions feature is off.
 */
function isGoneError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    (error as { status?: unknown }).status === 404
  )
}

/**
 * The inline "Allow / Don't ask again / Skip" prompt for a gated tool call.
 *
 * Nothing runs until one of these is clicked: the Sim orchestrator is holding
 * the tool's result, and therefore the whole mothership turn, on the answer.
 * The arguments sit in the card itself, because they are what is being approved.
 */
export function ToolPermissionCard({
  toolCallId,
  toolName,
  displayTitle,
  params,
}: ToolPermissionCardProps) {
  const queryClient = useQueryClient()
  const { isCapabilityAllowed } = usePermissionConfig()
  const [submitting, setSubmitting] = useState<Decision | null>(null)
  const [expired, setExpired] = useState(false)

  const register = useToolPermissionStore((state) => state.register)
  const unregister = useToolPermissionStore((state) => state.unregister)
  const markSubmitted = useToolPermissionStore((state) => state.markSubmitted)
  const clearSubmitted = useToolPermissionStore((state) => state.clearSubmitted)
  const awaitingIds = useToolPermissionStore((state) => state.awaitingIds)
  const submittedIds = useToolPermissionStore((state) => state.submittedIds)

  useEffect(() => {
    register(toolCallId)
    return () => unregister(toolCallId)
  }, [register, unregister, toolCallId])

  const outstandingIds = awaitingIds.filter((id) => !submittedIds.includes(id))
  const isSubmitted = submittedIds.includes(toolCallId)
  // Only the first outstanding card offers the bulk action, so N cards do not
  // each render their own "Allow all".
  const showBulkActions = outstandingIds.length > 1 && outstandingIds[0] === toolCallId
  // The server remembers one answer for every browser action, so say so.
  const isBrowserTool = isBrowserToolName(toolName)

  const submit = useCallback(
    async (decision: Decision, ids: string[]) => {
      setSubmitting(decision)
      markSubmitted(ids)
      try {
        await requestJson(copilotToolPermissionContract, {
          body: { decisions: ids.map((id) => ({ toolCallId: id, decision })) },
        })
        if (decision === 'always_allow') {
          void queryClient.invalidateQueries({ queryKey: generalSettingsKeys.settings() })
        }
      } catch (error) {
        logger.error('Failed to submit tool permission decision', { toolCallId, decision, error })
        // A 404 means there is nothing left to answer — the turn ended, the
        // server restarted, or permissions were switched off under us. Retrying
        // cannot help, so retire the prompt instead of leaving buttons that do
        // nothing but log.
        if (isGoneError(error)) {
          setExpired(true)
          return
        }
        // Anything else may be transient. Put the cards back so the user can
        // try again, since the turn is still blocked on this answer.
        toast.error("Couldn't save choice")
        clearSubmitted(ids)
        setSubmitting(null)
      }
    },
    [clearSubmitted, markSubmitted, queryClient, toolCallId]
  )

  const fields = useMemo(() => toolApprovalFields(toolName, params), [toolName, params])
  const busy = submitting !== null || isSubmitted

  if (expired) {
    return (
      <div className={ACTIVITY_ROW_CLASS}>
        <span
          aria-hidden='true'
          className={cn(ACTIVITY_ICON_SLOT_CLASS, 'text-[var(--text-icon)]')}
        >
          <ShieldCheck className='size-full' />
        </span>
        <span className='truncate text-sm text-[var(--text-muted)]'>
          {displayTitle} · Request expired
        </span>
      </div>
    )
  }

  return (
    <InteractionCard>
      <div className={ACTIVITY_ROW_CLASS}>
        <span
          aria-hidden='true'
          className={cn(ACTIVITY_ICON_SLOT_CLASS, 'text-[var(--text-icon)]')}
        >
          <ShieldCheck className='size-full' />
        </span>
        <div className='flex min-w-0 flex-1 flex-wrap items-center gap-1'>
          <OverflowText
            label={displayTitle}
            className='mr-1 flex-1 text-sm text-[var(--text-primary)]'
          />

          <Chip
            size='sm'
            variant='primary'
            disabled={busy}
            disabledReason={SAVING_CHOICE_REASON}
            onClick={() => void submit('allow', [toolCallId])}
          >
            Allow
          </Chip>
          {isCapabilityAllowed('copilot.tool_auto_approval') && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Chip
                  size='sm'
                  variant='border-shadow'
                  rightIcon={ChevronDown}
                  disabled={busy}
                  disabledReason={SAVING_CHOICE_REASON}
                >
                  Don't ask again
                </Chip>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='start' width='menu'>
                <DropdownMenuItem onSelect={() => void submit('allow_chat', [toolCallId])}>
                  {isBrowserTool ? 'Browser actions in this chat' : 'For this chat'}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void submit('always_allow', [toolCallId])}>
                  {isBrowserTool ? 'Browser actions in every chat' : 'For every chat'}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Chip
            size='sm'
            disabled={busy}
            disabledReason={SAVING_CHOICE_REASON}
            onClick={() => void submit('skip', [toolCallId])}
          >
            Skip
          </Chip>
        </div>
      </div>

      <ActivityTextColumn>
        <div className='flex flex-col gap-2'>
          {fields.map((field) => (
            <div key={field.label} className='flex min-w-0 flex-col gap-1'>
              <span className='text-caption text-[var(--text-muted)]'>{field.label}</span>
              <ScrollableValue label={field.label} className='font-mono text-caption break-all'>
                {field.value}
              </ScrollableValue>
            </div>
          ))}
        </div>
      </ActivityTextColumn>

      {showBulkActions && (
        <ActivityTextColumn>
          <div className='flex flex-wrap items-center gap-1'>
            <span className='mr-1 text-caption leading-4.5 text-[var(--text-muted)]'>
              {countLabel(outstandingIds.length, 'tool')} need permission
            </span>
            <Chip
              size='sm'
              disabled={busy}
              disabledReason={SAVING_CHOICE_REASON}
              onClick={() => void submit('allow', outstandingIds)}
            >
              Allow all
            </Chip>
            <Chip
              size='sm'
              disabled={busy}
              disabledReason={SAVING_CHOICE_REASON}
              onClick={() => void submit('skip', outstandingIds)}
            >
              Skip all
            </Chip>
          </div>
        </ActivityTextColumn>
      )}
    </InteractionCard>
  )
}
