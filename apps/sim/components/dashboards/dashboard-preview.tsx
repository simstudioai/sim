'use client'

import { Suspense, useMemo } from 'react'
import { useQueryStates } from 'nuqs'
import { DashboardControls } from '@/components/dashboards/dashboard-controls'
import { DashboardInteractionContext } from '@/components/dashboards/dashboard-interactions'
import { DashboardLayout } from '@/components/dashboards/dashboard-layout'
import {
  dashboardParsers,
  dashboardUrlKeys,
  dashboardUrlOptions,
} from '@/components/dashboards/search-params'
import { useDashboardTime } from '@/components/dashboards/use-dashboard-time'
import { type DashboardSpec, dashboardTableIds, parseDashboardSpec } from '@/lib/dashboards/spec'

interface DashboardPreviewProps {
  content: string
  workspaceId: string
  dashboardId: string
  isStreaming?: boolean
  readOnly?: boolean
}
interface DashboardViewProps {
  spec: DashboardSpec
  workspaceId: string
  dashboardId: string
}

function DashboardView({ spec, workspaceId, dashboardId }: DashboardViewProps) {
  const [state, setState] = useQueryStates(dashboardParsers, {
    ...dashboardUrlOptions,
    urlKeys: dashboardUrlKeys(dashboardId),
  })
  const time = useDashboardTime({
    state,
    setState: (update) => void setState(update),
    time: spec.time,
    workspaceId,
    tableIds: dashboardTableIds(spec.blocks, spec.source),
  })
  const firstBlock = spec.blocks[0]
  const description = firstBlock && 'text' in firstBlock ? firstBlock.text : null
  const startIndex = description === null ? 0 : 1
  return (
    <div className='mx-auto flex w-full max-w-[1120px] flex-col gap-6'>
      <header className='grid grid-cols-1 items-start gap-4 @min-[1000px]/dashboard:grid-cols-[minmax(0,1fr)_auto]'>
        <div className='flex min-w-0 flex-col gap-1'>
          <h1 className='text-2xl leading-tight tracking-[-0.02em] text-[var(--text-primary)] @min-[1000px]/dashboard:text-3xl'>
            {spec.title}
          </h1>
          {description && (
            <p className='max-w-[72ch] text-md break-words whitespace-pre-wrap text-[var(--text-muted)]'>
              {description}
            </p>
          )}
        </div>
        <DashboardControls {...time.controls} />
      </header>
      {time.inputError && (
        <p role='alert' className='text-caption text-[var(--text-error)]'>
          {time.inputError}
        </p>
      )}
      {time.rangeError ? (
        <p role='status' className='text-caption text-[var(--text-muted)]'>
          {time.rangeError}
        </p>
      ) : (
        <DashboardInteractionContext value={time.interactions}>
          <DashboardLayout
            blocks={spec.blocks.slice(startIndex)}
            startIndex={startIndex}
            defaults={spec.source}
            workspaceId={workspaceId}
            dashboardId={dashboardId}
            range={time.range}
            now={time.now}
            highlights={spec.highlights}
          />
        </DashboardInteractionContext>
      )}
    </div>
  )
}

export function DashboardPreview({
  content,
  workspaceId,
  dashboardId,
  isStreaming,
  readOnly,
}: DashboardPreviewProps) {
  const parsed = useMemo(() => parseDashboardSpec(content), [content])
  const loading = (
    <p role='status' className='p-6 text-caption text-[var(--text-muted)]'>
      Loading dashboard...
    </p>
  )
  if (!parsed.spec)
    return isStreaming ? (
      loading
    ) : (
      <pre
        role='alert'
        className='overflow-auto p-6 text-caption whitespace-pre-wrap text-[var(--text-error)]'
      >
        {parsed.error}
      </pre>
    )
  if (readOnly)
    return (
      <p className='p-6 text-small text-[var(--text-muted)]'>
        Open this dashboard in its workspace to see live data.
      </p>
    )
  return (
    <div className='@container/dashboard min-h-0 flex-1 overflow-auto font-season'>
      <div className='px-4 py-6 @min-[640px]/dashboard:p-8'>
        <Suspense fallback={loading}>
          <DashboardView
            key={`${workspaceId}/${dashboardId}`}
            spec={parsed.spec}
            workspaceId={workspaceId}
            dashboardId={dashboardId}
          />
        </Suspense>
      </div>
    </div>
  )
}
