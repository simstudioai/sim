'use client'

import { ChipConfirmModal, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import type { PurgedRun } from '@/lib/api/contracts/logs'
import { usePurgeLogs } from '@/hooks/queries/logs'

interface PurgeLogsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  runIds: string[]
  /** Runs once the purge settles, whether or not every log went, before the modal reports it. */
  refreshLogs: () => Promise<void>
}

/** Says what is left, since a purge that leaves a log or a stored value behind is not finished. */
function reportPurge(results: PurgedRun[]) {
  const left = results.filter(({ outcome }) => outcome !== 'purged')
  const keptValueCount = results.reduce((total, result) => total + result.keptValueCount, 0)
  const notes = new Set(left.flatMap(({ message }) => message ?? []))
  if (keptValueCount > 0) {
    notes.add(
      keptValueCount === 1
        ? 'One large value was kept because another run or agent memory still uses it.'
        : `${keptValueCount} large values were kept because other runs or agent memory still use them.`
    )
  }
  const description = [...notes].join(' ') || undefined
  const isSingle = results.length === 1
  if (left.length > 0) {
    toast.error(
      isSingle ? 'Log not purged' : `${left.length} of ${results.length} logs not purged`,
      { description }
    )
    return
  }
  const title = isSingle ? 'Log purged' : `${results.length} logs purged`
  if (description) toast.warning(title, { description })
  else toast.success(title)
}

export function PurgeLogsModal({
  open,
  onOpenChange,
  workspaceId,
  runIds,
  refreshLogs,
}: PurgeLogsModalProps) {
  const purgeLogs = usePurgeLogs(workspaceId, { refreshLogs })
  const title = runIds.length === 1 ? 'Purge log' : `Purge ${runIds.length} logs`

  async function handlePurge() {
    try {
      const results = await purgeLogs.mutateAsync(runIds)
      onOpenChange(false)
      reportPurge(results)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to purge logs'))
    }
  }

  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      text={[
        runIds.length === 1
          ? "This deletes the run's inputs, outputs, trace, and files, and those of the child workflows and custom blocks it ran. "
          : 'This deletes the inputs, outputs, traces, and files of these runs, and those of the child workflows and custom blocks they ran. ',
        { text: 'This cannot be undone.', error: true },
        ' Text saved elsewhere, such as in tables or agent memory, stays.',
      ]}
      confirm={{
        label: 'Purge',
        onClick: handlePurge,
        pending: purgeLogs.isPending,
        pendingLabel: 'Purging...',
      }}
    />
  )
}
