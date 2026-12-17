import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'
import { CircleCheck, Loader } from '@sim/emcn/icons'
import type { GleanImportReport, GleanImportRun } from '@/lib/api/contracts/glean-import'
import { countLabel } from '@/lib/core/utils/count-label'
import {
  type ImportedSection,
  SECTION_COPY,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'

interface ProgressRow {
  label: string
  value: string
  state: 'done' | 'going' | 'waiting'
}

interface ProgressRowsProps {
  rows: ProgressRow[]
}

function ProgressRows({ rows }: ProgressRowsProps) {
  return (
    <ul className='rounded-lg border border-[var(--border)]'>
      {rows.map(({ label, value, state }) => (
        <li
          key={label}
          className={cn(
            'flex items-center gap-2.5 border-[var(--border)] border-b px-3 py-3 text-sm last:border-b-0',
            state === 'waiting' ? 'text-[var(--text-muted)]' : 'text-[var(--text-body)]'
          )}
        >
          {state === 'done' ? (
            <CircleCheck className='size-[14px] shrink-0 text-[var(--brand-blue)]' />
          ) : (
            <Loader
              animate={state === 'going'}
              className={cn(
                'size-[14px] shrink-0 text-[var(--text-icon)]',
                state === 'waiting' && 'invisible'
              )}
            />
          )}
          <span className='min-w-0 flex-1'>{label}</span>
          <span className='shrink-0 text-right text-[var(--text-muted)] max-sm:max-w-[50%]'>
            {value}
          </span>
        </li>
      ))}
    </ul>
  )
}

interface ScanningViewProps {
  run: GleanImportRun
  sections: ImportedSection[]
  /** The way out of Glean, which a run that waits for an admin must not take away. */
  account: ReactNode
}

/** While Sim lists what is in the person's Glean. Nothing is copied yet. */
export function ScanningView({ run, sections, account }: ScanningViewProps) {
  const found = (section: ImportedSection) =>
    run.sections.find((row) => row.section === section)?.found ?? 0
  const isPaused = run.status === 'paused'
  return (
    <SettingsSection label='Looking through your Glean' action={account}>
      <div className='flex flex-col gap-4'>
        <p
          className='flex items-start gap-2 text-pretty text-[var(--text-body)] text-sm'
          role='status'
        >
          {!isPaused && (
            <Loader animate className='mt-[3px] size-[14px] shrink-0 text-[var(--text-icon)]' />
          )}
          Nothing is copied yet. This can take a few minutes, and you can leave this page.
        </p>
        <ProgressRows
          rows={sections.map((section) => ({
            label: SECTION_COPY[section].label,
            value: found(section) > 0 ? `${found(section).toLocaleString()} found` : 'None yet',
            state: !isPaused && found(section) > 0 ? 'going' : 'waiting',
          }))}
        />
      </div>
    </SettingsSection>
  )
}

interface ImportingViewProps {
  run: GleanImportRun
  sections: ImportedSection[]
  report: GleanImportReport
  account: ReactNode
}

/** While the first import runs, which it does whether or not this page is open. */
export function ImportingView({ run, sections, report, account }: ImportingViewProps) {
  const isPaused = run.status === 'paused'
  const rows = sections.flatMap((section) => {
    const counts = run.sections.find((row) => row.section === section)
    /** The run counts what it is bringing over, with what it finds on the way; the report cannot. */
    const total =
      counts?.selected ?? report.sections.find((row) => row.section === section)?.selected ?? 0
    if (total === 0) return []
    const handled = counts ? counts.imported + counts.skipped + counts.waiting + counts.failed : 0
    const missed = counts ? counts.waiting + counts.failed : 0
    return [{ section, total, done: Math.min(total, handled), missed }]
  })
  const total = rows.reduce((sum, row) => sum + row.total, 0)
  const done = rows.reduce((sum, row) => sum + row.done, 0)
  /** Types come over one at a time, so the first unfinished one is the one under way. */
  const current = rows.find((row) => row.done < row.total)

  return (
    <SettingsSection label='Importing from Glean' action={account}>
      <div className='flex flex-col gap-4'>
        <div className='flex flex-col gap-3'>
          <p className='text-pretty text-[var(--text-body)] text-sm'>
            {done.toLocaleString()} of {countLabel(total, 'item')}. You can leave this page. Sim
            keeps going and shows the result here.
          </p>
          <div
            role='progressbar'
            aria-label='Importing from Glean'
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
            className='h-1.5 overflow-hidden rounded-full bg-[var(--surface-active)]'
          >
            <div
              className='size-full origin-left rounded-full bg-[var(--brand-blue)] transition-transform duration-500'
              style={{ transform: `scaleX(${total > 0 ? done / total : 0})` }}
            />
          </div>
        </div>
        <ProgressRows
          rows={rows.map((row) => ({
            label: SECTION_COPY[row.section].label,
            value:
              row.done === 0 && row !== current
                ? 'Waiting'
                : `${row.done.toLocaleString()} of ${row.total.toLocaleString()}${row.missed > 0 ? `, ${row.missed.toLocaleString()} didn't come over` : ''}`,
            state:
              row.done === row.total ? 'done' : row === current && !isPaused ? 'going' : 'waiting',
          }))}
        />
      </div>
    </SettingsSection>
  )
}
