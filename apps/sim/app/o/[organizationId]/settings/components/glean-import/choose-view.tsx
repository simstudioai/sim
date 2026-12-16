'use client'

import { useState } from 'react'
import { Checkbox, Chip, cn, Expandable, ExpandableContent, Label, Switch, toast } from '@sim/emcn'
import { ChevronDown } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import type { GleanImport, GleanImportReport } from '@/lib/api/contracts/glean-import'
import {
  countItems,
  describeNotImportable,
  formatDay,
  IMPORTED_SECTIONS,
  type ImportedSection,
  SECTION_COPY,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { SectionItems } from '@/app/o/[organizationId]/settings/components/glean-import/section-items'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  useIsSavingGleanImportSelection,
  useUpdateGleanImportSelection,
} from '@/hooks/queries/glean-import'

interface SectionRowProps {
  organizationId: string
  section: ImportedSection
  counts: GleanImportReport['sections'][number] | undefined
  /** Why nothing of this type can come over now; null when it can. */
  blocked: string | null
  asOf: string
  onTickAll: (selected: boolean) => void
  onTick: (id: string, selected: boolean) => void
}

function SectionRow({
  organizationId,
  section,
  counts,
  blocked,
  asOf,
  onTickAll,
  onTick,
}: SectionRowProps) {
  const [open, setOpen] = useState(false)
  const { label, detail, landsIn } = SECTION_COPY[section]
  const { found = 0, selected = 0, notImportable = 0 } = counts ?? {}
  const canChoose = blocked === null && found > 0
  const isAll = selected === found

  return (
    <li className='border-[var(--border)] border-b last:border-b-0'>
      <Expandable expanded={open && canChoose}>
        <div className='flex items-start gap-2.5 px-3 py-3'>
          <Checkbox
            className='mt-0.5'
            aria-label={`Import ${label}`}
            checked={canChoose && selected > 0 ? (isAll ? true : 'indeterminate') : false}
            disabled={!canChoose}
            onCheckedChange={() => onTickAll(!isAll)}
          />
          <button
            type='button'
            className='flex min-w-0 flex-1 items-start gap-3 text-left text-sm disabled:cursor-default'
            aria-expanded={open && canChoose}
            disabled={!canChoose}
            onClick={() => setOpen(!open)}
          >
            <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
              <span className={canChoose ? 'text-[var(--text-body)]' : 'text-[var(--text-muted)]'}>
                {label}
              </span>
              <span className='text-pretty text-[var(--text-muted)] text-caption'>
                {blocked ?? detail}
                {blocked === null &&
                  notImportable > 0 &&
                  ` ${describeNotImportable(section, notImportable)}`}
              </span>
            </span>
            <span
              className={cn(
                'shrink-0 text-right sm:w-[96px]',
                canChoose ? 'text-[var(--text-body)]' : 'text-[var(--text-muted)]'
              )}
            >
              {found === 0
                ? 'None'
                : selected > 0 && !isAll
                  ? `${selected.toLocaleString()} of ${found.toLocaleString()}`
                  : found.toLocaleString()}
            </span>
            <span className='w-[140px] shrink-0 text-[var(--text-muted)] max-sm:hidden'>
              {landsIn}
            </span>
            <ChevronDown
              className={cn(
                'mt-[3px] size-[14px] shrink-0 text-[var(--text-icon)] transition-transform',
                open && canChoose && 'rotate-180',
                !canChoose && 'invisible'
              )}
            />
          </button>
        </div>
        <ExpandableContent>
          <SectionItems
            organizationId={organizationId}
            section={section}
            label={label}
            asOf={asOf}
            found={found}
            newComeOver={counts?.mode === 'all_except_excluded'}
            onTick={onTick}
          />
        </ExpandableContent>
      </Expandable>
    </li>
  )
}

interface ChooseViewProps {
  organizationId: string
  state: GleanImport
  report: GleanImportReport
  asOf: string
  /** The way out of Glean, beside the list's heading. */
  account: React.ReactNode
  isStarting: boolean
  onImport: () => void
}

/** Everything Sim found, to tick by type or one by one. */
export function ChooseView({
  organizationId,
  state,
  report,
  asOf,
  account,
  isStarting,
  onImport,
}: ChooseViewProps) {
  const update = useUpdateGleanImportSelection(organizationId)
  const isSaving = useIsSavingGleanImportSelection(organizationId)
  const countsOf = (section: ImportedSection) =>
    report.sections.find((row) => row.section === section)

  const blockedReason = (section: ImportedSection): string | null => {
    const kind = section === 'meeting' ? 'meeting' : 'artifact'
    const unreadable = state.kinds.find((row) => row.kind === kind && !row.readable)
    if (unreadable) return unreadable.reason ?? 'Not available to import.'
    if (kind === 'artifact' && !state.hasPersonalWorkspace) {
      return 'Needs your personal workspace, which is not ready yet. Everything else can come over now.'
    }
    return null
  }

  const save = (variables: Parameters<typeof update.mutate>[0]) =>
    update.mutate(variables, {
      onError: (error) => toast.error(getErrorMessage(error, "Couldn't save your choice")),
    })

  const hasImported = state.firstImportedAt !== null
  const total = IMPORTED_SECTIONS.reduce(
    (sum, section) =>
      blockedReason(section) === null ? sum + (countsOf(section)?.selected ?? 0) : sum,
    0
  )
  const canImport =
    total > 0 && state.connection === 'connected' && !state.paused && !isSaving && !isStarting

  return (
    <>
      <SettingsSection
        label={hasImported ? 'In your Glean' : 'Choose what to import'}
        action={account}
      >
        <ul className='overflow-hidden rounded-lg border border-[var(--border)]'>
          {IMPORTED_SECTIONS.map((section) => (
            <SectionRow
              key={section}
              organizationId={organizationId}
              section={section}
              counts={countsOf(section)}
              blocked={blockedReason(section)}
              asOf={asOf}
              onTickAll={(selected) =>
                save({
                  body: {
                    sections: [
                      { section, mode: selected ? 'all_except_excluded' : 'only_selected' },
                    ],
                  },
                })
              }
              onTick={(id, selected) => save({ body: { items: [{ id, selected }] }, section })}
            />
          ))}
        </ul>
      </SettingsSection>
      <DailyImporting
        shutoffAt={state.shutoffAt}
        checked={state.keepImporting}
        onCheckedChange={(keepImporting) => save({ body: { keepImporting } })}
      />
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <p className='text-[var(--text-muted)] text-caption'>
          Everything you import is private to you. Nothing in Glean changes.
        </p>
        <Chip variant='primary' disabled={!canImport} onClick={onImport}>
          {isStarting
            ? 'Starting'
            : hasImported || total === 0
              ? 'Import now'
              : `Import ${countItems(total)}`}
        </Chip>
      </div>
    </>
  )
}

interface DailyImportingProps {
  shutoffAt: string | null
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}

export function DailyImporting({ shutoffAt, checked, onCheckedChange }: DailyImportingProps) {
  return (
    <div className='flex items-center justify-between gap-4 rounded-lg border border-[var(--border)] px-3 py-3'>
      <div className='flex flex-col gap-1'>
        <Label htmlFor='glean-keep-importing'>Keep importing until Glean shuts off</Label>
        <p className='text-pretty text-[var(--text-muted)] text-caption'>
          New and changed meetings and documents come over each day
          {shutoffAt && ` until ${formatDay(shutoffAt)}`}. Anything you untick stays out.
        </p>
      </div>
      <Switch id='glean-keep-importing' checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  )
}
