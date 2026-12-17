'use client'

import { type ReactNode, useState } from 'react'
import { Checkbox, ChipLink, cn, Expandable, ExpandableContent, Label, Switch } from '@sim/emcn'
import { ChevronDown } from '@sim/emcn/icons'
import type {
  GleanImport,
  GleanImportItem,
  GleanImportReport,
} from '@/lib/api/contracts/glean-import'
import { organizationRoutes } from '@/lib/navigation/paths'
import {
  describeInterval,
  describeNotImportable,
  describeOwnersUnknown,
  describeUnopened,
  type ImportedSection,
  SECTION_COPY,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import {
  blockedReason,
  sectionsOf,
} from '@/app/o/[organizationId]/settings/components/glean-import/screen'
import { SectionItems } from '@/app/o/[organizationId]/settings/components/glean-import/section-items'
import { folderedResourceListHref } from '@/app/workspace/[workspaceId]/components/folders'
import { useUpdateGleanImportSelection } from '@/hooks/queries/glean-import'

interface DestinationProps {
  organizationId: string
  destination: GleanImportReport['sections'][number]['destination']
  /** The place's name, for before anything has landed there. */
  children: ReactNode
}

/** Where a type's items land, as a link once there is something there to open. */
function Destination({ organizationId, destination, children }: DestinationProps) {
  if (destination?.type === 'meeting') {
    return (
      <ChipLink className='-ml-2' href={organizationRoutes(organizationId).meetings}>
        Open Meetings
      </ChipLink>
    )
  }
  if (destination?.type === 'sim_link') {
    return (
      <ChipLink className='-ml-2' href={organizationRoutes(organizationId).simLinks}>
        Open Links
      </ChipLink>
    )
  }
  if (destination?.id && destination.workspaceId) {
    return (
      <ChipLink
        className='-ml-2'
        href={folderedResourceListHref('file', destination.workspaceId, destination.id)}
      >
        Open folder
      </ChipLink>
    )
  }
  return <>{children}</>
}

interface SectionRowProps {
  organizationId: string
  section: ImportedSection
  counts: GleanImportReport['sections'][number] | undefined
  /** Why nothing of this type can come over now; null when it can. */
  blocked: string | null
  asOf: string
  /** Says what has come over, for someone who has imported before. */
  hasImported: boolean
  onTickAll: (selected: boolean) => void
  onTick: (item: GleanImportItem, selected: boolean) => void
}

function SectionRow({
  organizationId,
  section,
  counts,
  blocked,
  asOf,
  hasImported,
  onTickAll,
  onTick,
}: SectionRowProps) {
  const [open, setOpen] = useState(false)
  const { label, detail, landsIn } = SECTION_COPY[section]
  const {
    found = 0,
    tickable = 0,
    tickableSelected = 0,
    selected = 0,
    imported = 0,
    failed = 0,
    notImportable = 0,
    unopened = 0,
    deletedInSim = 0,
  } = counts ?? {}
  const canChoose = blocked === null && found > 0
  /** Never more than are ticked: unticking the whole type shows before the rest is counted again. */
  const deleted = Math.min(selected, deletedInSim)
  /** Everything ticking the type can reach, which leaves out what belongs to someone else. */
  const isAll = tickableSelected === tickable
  /** With nothing found yet, the box says whether new items of the type will come over. */
  const isEmpty = blocked === null && found === 0 && counts !== undefined
  const takesNew = counts?.mode === 'all_except_excluded'
  const canOpen =
    counts?.destination?.type === 'meeting' ||
    counts?.destination?.type === 'sim_link' ||
    Boolean(counts?.destination?.id)

  const describeCount = () => {
    if (found === 0) return 'None'
    if (hasImported && selected > 0) {
      const done = Math.min(selected, counts?.importedSelected ?? 0)
      return `${done.toLocaleString()} of ${selected.toLocaleString()} imported`
    }
    if (hasImported) {
      return imported > 0
        ? `${imported.toLocaleString()} imported`
        : `${found.toLocaleString()} found`
    }
    return selected > 0 && selected < found
      ? `${selected.toLocaleString()} of ${found.toLocaleString()}`
      : found.toLocaleString()
  }

  return (
    <li className='border-[var(--border)] border-b last:border-b-0'>
      <Expandable expanded={open && canChoose}>
        <div className='flex items-start gap-2.5 px-3 py-3'>
          <Checkbox
            className='mt-0.5'
            aria-label={`Import ${label}`}
            checked={isEmpty ? takesNew : canChoose && selected > 0 && (isAll || 'indeterminate')}
            disabled={!(isEmpty || (canChoose && (tickable > 0 || selected > 0)))}
            onCheckedChange={() => onTickAll(isEmpty ? !takesNew : !isAll)}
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
                {blocked === null && unopened > 0 && ` ${describeUnopened(section, unopened)}`}
                {blocked === null &&
                  found > 0 &&
                  counts?.ownersUnknown &&
                  ` ${describeOwnersUnknown(selected)}`}
              </span>
            </span>
            <span
              className={cn(
                'shrink-0 text-right sm:w-[120px]',
                canChoose ? 'text-[var(--text-body)]' : 'text-[var(--text-muted)]'
              )}
            >
              {describeCount()}
              {hasImported && deleted > 0 && (
                <span className='block text-[var(--text-muted)] text-caption'>
                  {deleted.toLocaleString()} deleted in Sim
                </span>
              )}
              {hasImported && blocked === null && failed > 0 && (
                <span className='block text-[var(--text-error)] text-caption'>
                  {failed.toLocaleString()} failed
                </span>
              )}
            </span>
          </button>
          <span className='flex h-5 w-[128px] shrink-0 items-center text-[var(--text-muted)] text-sm max-sm:hidden'>
            <Destination organizationId={organizationId} destination={counts?.destination ?? null}>
              {landsIn}
            </Destination>
          </span>
          <button
            type='button'
            tabIndex={-1}
            aria-hidden
            className={cn('mt-[3px] shrink-0', !canChoose && 'invisible')}
            onClick={() => setOpen(!open)}
          >
            <ChevronDown
              className={cn(
                'size-[14px] text-[var(--text-icon)] transition-transform',
                open && canChoose && 'rotate-180'
              )}
            />
          </button>
        </div>
        {canOpen && (
          <div className='pb-2 pl-[38px] sm:hidden'>
            <Destination organizationId={organizationId} destination={counts?.destination ?? null}>
              {landsIn}
            </Destination>
          </div>
        )}
        <ExpandableContent>
          <SectionItems
            organizationId={organizationId}
            section={section}
            label={label}
            asOf={asOf}
            found={found}
            newComeOver={takesNew}
            hasImported={hasImported}
            onTick={onTick}
          />
        </ExpandableContent>
      </Expandable>
    </li>
  )
}

interface ContentListProps {
  organizationId: string
  state: GleanImport
  report: GleanImportReport
  asOf: string
}

/** Everything Sim found by type, to tick whole or item by item, before an import and after it. */
export function ContentList({ organizationId, state, report, asOf }: ContentListProps) {
  const update = useUpdateGleanImportSelection(organizationId)
  return (
    <ul className='overflow-hidden rounded-lg border border-[var(--border)]'>
      {sectionsOf(state).map((section) => (
        <SectionRow
          key={section}
          organizationId={organizationId}
          section={section}
          counts={report.sections.find((row) => row.section === section)}
          blocked={blockedReason(state, section)}
          asOf={asOf}
          hasImported={state.firstImportedAt !== null}
          onTickAll={(selected) =>
            update.mutate({
              body: {
                sections: [{ section, mode: selected ? 'all_except_excluded' : 'only_selected' }],
              },
            })
          }
          onTick={({ id, status }, selected) =>
            update.mutate({ body: { items: [{ id, selected }] }, section, status })
          }
        />
      ))}
    </ul>
  )
}

interface KeepImportingProps {
  organizationId: string
  state: GleanImport
}

/** The person's own say in what comes over by itself. An admin decides how often. */
export function KeepImporting({ organizationId, state }: KeepImportingProps) {
  const update = useUpdateGleanImportSelection(organizationId)
  return (
    <div className='flex items-center justify-between gap-4 rounded-lg border border-[var(--border)] px-3 py-3'>
      <div className='flex flex-col gap-1'>
        <Label htmlFor='glean-keep-importing'>Keep importing</Label>
        <p className='text-pretty text-[var(--text-muted)] text-caption'>
          New and changed items come over{' '}
          {describeInterval(state.syncIntervalMinutes).toLowerCase()}. Anything you untick stays
          out.
        </p>
      </div>
      <Switch
        id='glean-keep-importing'
        checked={state.keepImporting}
        onCheckedChange={(checked) => update.mutate({ body: { keepImporting: checked } })}
      />
    </div>
  )
}
