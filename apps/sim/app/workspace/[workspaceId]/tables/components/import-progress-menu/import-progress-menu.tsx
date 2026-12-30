'use client'

import {
  Chip,
  cn,
  Popover,
  POPOVER_ANIMATION_CLASSES,
  PopoverContent,
  PopoverTrigger,
  ProgressItem,
  Spinner,
  toast,
} from '@sim/emcn'
import { CircleAlert, CircleCheck } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { cancelTableImport, downloadExportResult } from '@/hooks/queries/tables'
import { useImportTrayStore } from '@/stores/table/import-tray/store'
import { getImportStage } from './import-stage'
import { type ImportRow, useWorkspaceImports } from './use-workspace-imports'

const logger = createLogger('ImportProgressMenu')

interface ImportProgressMenuProps {
  workspaceId: string | undefined
  /** When mounted inside a specific table's header, the indicator is scoped to that table. */
  tableId?: string
}

/**
 * Header affordance for background table jobs: a clickable `{done}/{total}` count that opens a
 * popover of per-job progress rows — CSV imports and exports (a ready export row carries a
 * Download action). Renders nothing when there are no jobs. The single job-progress surface for
 * both the tables list and the in-table view.
 */
export function ImportProgressMenu({ workspaceId, tableId }: ImportProgressMenuProps) {
  const imports = useWorkspaceImports(workspaceId, tableId)
  const dismiss = useImportTrayStore((state) => state.dismiss)
  const dismissJob = useImportTrayStore((state) => state.dismissJob)
  const cancelId = useImportTrayStore((state) => state.cancel)
  const menuOpen = useImportTrayStore((state) => state.menuOpen)
  const setMenuOpen = useImportTrayStore((state) => state.setMenuOpen)

  if (imports.length === 0) return null

  const total = imports.length
  const done = imports.filter((e) => e.phase === 'ready').length
  const anyRunning = imports.some((e) => e.phase === 'importing')
  const anyFailed = imports.some((e) => e.phase === 'failed')

  const cancel = (row: ImportRow) => {
    cancelId(row.id)
    // Worker already running — cancel it server-side now. (An upload still mid-flight is canceled by
    // the kickoff handler once its jobId is known; see the `consumeCanceled` branches.)
    if (row.jobId) {
      void cancelTableImport(row.workspaceId, row.jobId).catch(() => {})
    }
  }

  const download = (row: ImportRow) => {
    if (!row.jobId) return
    void downloadExportResult(row.workspaceId, row.jobId).catch((err) => {
      logger.error('Export download failed', { jobId: row.jobId, err })
      toast.error("Couldn't download export", { description: 'The export may have expired' })
    })
  }

  return (
    <Popover open={menuOpen} onOpenChange={setMenuOpen}>
      <PopoverTrigger asChild>
        <Chip
          leftAdornment={
            anyRunning ? (
              <Spinner />
            ) : anyFailed ? (
              <CircleAlert className='size-3.5 text-[var(--text-error)]' />
            ) : (
              <CircleCheck className='size-3.5 text-[var(--text-icon)]' />
            )
          }
        >
          <span className='tabular-nums'>
            {done}/{total}
          </span>
        </Chip>
      </PopoverTrigger>
      <PopoverContent
        appearance='panel'
        side='bottom'
        align='end'
        sideOffset={6}
        className={cn(
          'flex max-h-[400px] max-w-[min(420px,calc(100vw-16px))] min-w-[320px] flex-col overflow-auto',
          POPOVER_ANIMATION_CLASSES
        )}
      >
        {imports.map((row) => {
          const stage = getImportStage(row)
          const isReadyExport = row.jobType === 'export' && row.phase === 'ready' && row.hasResult
          return (
            <ProgressItem
              key={row.id}
              status={stage.status}
              title={stage.title}
              meta={stage.meta}
              detail={
                isReadyExport ? (
                  <Chip
                    size='sm'
                    onClick={() => download(row)}
                    aria-label={`Download ${row.title}`}
                  >
                    Download
                  </Chip>
                ) : (
                  stage.detail
                )
              }
              onCancel={row.phase === 'importing' ? () => cancel(row) : undefined}
              onDismiss={
                stage.dismissible
                  ? () => (row.jobType === 'export' ? dismissJob(row.id) : dismiss(row.id))
                  : undefined
              }
            />
          )
        })}
      </PopoverContent>
    </Popover>
  )
}
