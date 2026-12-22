'use client'

import { useCallback, useEffect, useState } from 'react'
import { isBrowserToolName } from '@sim/browser-protocol'
import {
  ChevronDown,
  Chip,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ShieldCheck,
  toast,
  Tooltip,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { truncate } from '@sim/utils/string'
import { useQueryClient } from '@tanstack/react-query'
import {
  ACTIVITY_ICON_SLOT_CLASS,
  ACTIVITY_ROW_CLASS,
  QUIET_TEXT_CLASS,
} from '@/components/ui/activity-status'
import { requestJson } from '@/lib/api/client/request'
import { copilotToolPermissionContract } from '@/lib/api/contracts/copilot'
import { InteractionCard } from '@/app/workspace/[workspaceId]/home/components/message-content/components/interaction-card'
import { generalSettingsKeys } from '@/hooks/queries/current-user-data'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useToolPermissionStore } from '@/stores/tool-permission/store'

const logger = createLogger('ToolPermissionCard')

type Decision = 'allow' | 'allow_chat' | 'always_allow' | 'skip'

interface ToolPermissionCardProps {
  toolCallId: string
  toolName: string
  /** The same human phrase the ordinary tool row would show, e.g. "Run bun test". */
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
 * What the tool was asked to do, for the tooltip.
 *
 * Truncated hard: arguments can be arbitrarily large (a whole file body), and
 * this is a confirmation affordance, not an inspector.
 */
function argsPreview(params: Record<string, unknown> | undefined): string | undefined {
  if (!params || Object.keys(params).length === 0) return undefined
  try {
    const json = JSON.stringify(params, null, 2)
    return truncate(json, 600, '…')
  } catch {
    return undefined
  }
}

/**
 * The inline "Allow / Don't ask again / Skip" prompt for a gated tool call.
 *
 * Nothing runs until one of these is clicked: the Sim orchestrator is holding
 * the tool's result, and therefore the whole mothership turn, on the answer.
 * Rendered in the shared interaction card, with the choices as small buttons
 * under the tool's title.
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
  const [alwaysAllowOpen, setAlwaysAllowOpen] = useState(false)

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
        toast.error('Failed to save your choice. Try again.')
        clearSubmitted(ids)
        setSubmitting(null)
      }
    },
    [clearSubmitted, markSubmitted, queryClient, toolCallId]
  )

  const preview = argsPreview(params)
  const busy = submitting !== null || isSubmitted

  if (expired) {
    return (
      <p className={cn('text-sm leading-5 break-words', QUIET_TEXT_CLASS)}>
        {displayTitle} — this request is no longer active
      </p>
    )
  }

  const titleText = (
    <span className='min-w-0 cursor-default break-words text-[var(--text-primary)]'>
      {displayTitle}
    </span>
  )

  return (
    <InteractionCard
      title={
        <span className={ACTIVITY_ROW_CLASS}>
          <span
            aria-hidden='true'
            className={cn(ACTIVITY_ICON_SLOT_CLASS, 'text-[var(--text-icon)]')}
          >
            <ShieldCheck className='size-full' />
          </span>
          {preview ? (
            <Tooltip.Root>
              <Tooltip.Trigger asChild>{titleText}</Tooltip.Trigger>
              <Tooltip.Content>
                <div className='max-w-[320px]'>
                  <div className='mb-1 text-xs'>{toolName}</div>
                  <pre className='font-mono text-xs break-all whitespace-pre-wrap'>{preview}</pre>
                </div>
              </Tooltip.Content>
            </Tooltip.Root>
          ) : (
            titleText
          )}
        </span>
      }
    >
      <div className='flex flex-wrap items-center gap-2'>
        <Chip
          type='button'
          variant='primary'
          size='sm'
          disabled={busy}
          onClick={() => void submit('allow', [toolCallId])}
        >
          Allow
        </Chip>
        {isCapabilityAllowed('copilot.tool_auto_approval') && (
          <DropdownMenu open={alwaysAllowOpen} onOpenChange={setAlwaysAllowOpen}>
            <DropdownMenuTrigger asChild>
              <Chip
                type='button'
                size='sm'
                active={alwaysAllowOpen}
                disabled={busy}
                rightAdornment={
                  <ChevronDown className='size-[14px] shrink-0 text-[var(--text-icon)]' />
                }
              >
                Don't ask again
              </Chip>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='start'>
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
          type='button'
          size='sm'
          disabled={busy}
          onClick={() => void submit('skip', [toolCallId])}
        >
          Skip
        </Chip>
      </div>

      {showBulkActions && (
        <div className='flex flex-wrap items-center gap-2'>
          <span className={cn('text-caption leading-[18px]', QUIET_TEXT_CLASS)}>
            {outstandingIds.length} tools need permission
          </span>
          <div className='flex items-center gap-[2px]'>
            <Chip
              type='button'
              size='sm'
              disabled={busy}
              onClick={() => void submit('allow', outstandingIds)}
            >
              Allow all
            </Chip>
            <Chip
              type='button'
              size='sm'
              disabled={busy}
              onClick={() => void submit('skip', outstandingIds)}
            >
              Skip all
            </Chip>
          </div>
        </div>
      )}
    </InteractionCard>
  )
}
