import { memo, useCallback, useMemo } from 'react'
import { Chip, Tooltip } from '@sim/emcn'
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
    <div ref={preventZoomRef} className='absolute right-4 bottom-4 z-30 flex items-center gap-2'>
      <Chip variant='border-shadow' onClick={handleReject}>
        Reject
      </Chip>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <Chip variant='border-shadow' onClick={handleAccept}>
            Accept
          </Chip>
        </Tooltip.Trigger>
        <Tooltip.Content>
          <Tooltip.Shortcut keys={formatShortcut('Enter', { shift: true })}>
            Accept changes
          </Tooltip.Shortcut>
        </Tooltip.Content>
      </Tooltip.Root>
    </div>
  )
})
