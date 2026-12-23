import { memo, useCallback, useMemo } from 'react'
import { cn, focusRingClass, Tooltip } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { formatShortcut } from '@/lib/core/utils/platform'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { createCommand } from '@/app/workspace/[workspaceId]/utils/commands'
import { usePreventZoom } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks'
import { useWorkflowDiffStore } from '@/stores/workflow-diff'

const logger = createLogger('DiffControls')

export const DiffControls = memo(function DiffControls() {
  const isDiffReady = useWorkflowDiffStore((state) => state.isDiffReady)
  const hasActiveDiff = useWorkflowDiffStore((state) => state.hasActiveDiff)
  const acceptChanges = useWorkflowDiffStore((state) => state.acceptChanges)
  const rejectChanges = useWorkflowDiffStore((state) => state.rejectChanges)

  const handleAccept = useCallback(() => {
    logger.info('Accepting proposed changes with backup protection')
    acceptChanges().catch((error) => {
      logger.error('Failed to accept changes (background):', error)
    })
    logger.info('Accept triggered; UI will update optimistically')
  }, [acceptChanges])

  const handleReject = useCallback(() => {
    logger.info('Rejecting proposed changes (optimistic)')
    rejectChanges().catch((error) => {
      logger.error('Failed to reject changes (background):', error)
    })
  }, [rejectChanges])

  const preventZoomRef = usePreventZoom()

  const acceptCommand = useMemo(
    () =>
      createCommand({
        id: 'accept-diff-changes',
        handler: () => {
          if (hasActiveDiff && isDiffReady) {
            handleAccept()
          }
        },
      }),
    [hasActiveDiff, isDiffReady, handleAccept]
  )
  useRegisterGlobalCommands([acceptCommand])

  if (!hasActiveDiff || !isDiffReady) {
    return null
  }

  return (
    <div ref={preventZoomRef} className='absolute right-4 bottom-4 z-30'>
      <div
        className='group relative flex h-7.5 overflow-hidden rounded-sm'
        style={{ isolation: 'isolate' }}
      >
        {/* Reject side */}
        <button
          type='button'
          onClick={handleReject}
          className={cn(
            'relative flex h-full items-center border border-[var(--border)] bg-[var(--surface-4)] pr-5 pl-3 text-control text-[var(--text-secondary)] transition-colors hover-hover:bg-[var(--surface-6)] hover-hover:text-[var(--text-primary)] dark:hover-hover:bg-[var(--surface-5)]',
            focusRingClass
          )}
          style={{
            clipPath: 'polygon(0 0, calc(100% + 10px) 0, 100% 100%, 0 100%)',
            borderRadius: '4px 0 0 4px',
          }}
        >
          Reject
        </button>
        {/* Slanted divider - split gray/green */}
        <div
          className='pointer-events-none absolute top-0 bottom-0 z-10'
          style={{
            left: '66px',
            width: '2px',
            transform: 'skewX(-18.4deg)',
            background:
              'linear-gradient(to right, var(--border) 50%, color-mix(in srgb, var(--brand-accent) 70%, var(--color-black)) 50%)',
          }}
        />
        {/* Accept side */}
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button
              type='button'
              onClick={handleAccept}
              className={cn(
                'relative -ml-2.5 flex h-full items-center border border-black/15 bg-[var(--brand-accent)] pr-3 pl-5 text-control text-[var(--text-inverse)] transition-[background-color,border-color,fill,stroke] dark:border-white/10 hover-hover:brightness-110',
                focusRingClass
              )}
              style={{
                clipPath: 'polygon(10px 0, 100% 0, 100% 100%, 0 100%)',
                borderRadius: '0 4px 4px 0',
              }}
            >
              Accept
              <kbd className='ml-2 rounded border border-white/20 bg-white/10 px-1.5 py-0.5 font-sans text-micro font-medium'>
                {formatShortcut('Enter', { shift: true })}
              </kbd>
            </button>
          </Tooltip.Trigger>
          <Tooltip.Content>
            <Tooltip.Shortcut keys={formatShortcut('Enter', { shift: true })}>
              Accept changes
            </Tooltip.Shortcut>
          </Tooltip.Content>
        </Tooltip.Root>
      </div>
    </div>
  )
})
