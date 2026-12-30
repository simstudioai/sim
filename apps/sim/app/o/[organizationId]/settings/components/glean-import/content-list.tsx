'use client'

import { type ReactNode, useState } from 'react'
import {
  Checkbox,
  ChipLink,
  cn,
  Expandable,
  ExpandableContent,
  focusRingOutsetClass,
  Switch,
} from '@sim/emcn'
import { ChevronDown } from '@sim/emcn/icons'
import { formatCount } from '@sim/utils/formatting'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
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
    return <ChipLink href={organizationRoutes(organizationId).meetings}>Open Meetings</ChipLink>
  }
  if (destination?.type === 'sim_link') {
    return <ChipLink href={organizationRoutes(organizationId).simLinks}>Open Links</ChipLink>
  }
  if (destination?.id && destination.workspaceId) {
    return (
      <ChipLink href={folderedResourceListHref('file', destination.workspaceId, destination.id)}>
        Open folder
      </ChipLink>
    )
  }
  return <>{children}</>
}

interface SectionRowProps {
  organizationId: string
  section: ImportedSection
  counts: GleanImportReport['sections'][number]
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
    found,
    tickable,
    tickableSelected,
    selected,
    imported,
    importedSelected,
    failed,
    notImportable,
    unopened,
    deletedInSim,
    destination,
  } = counts
  const canChoose = blocked === null && found > 0
  /** Never more than are ticked: unticking the whole type shows before the rest is counted again. */
  const deleted = Math.min(selected, deletedInSim)
  /** Everything ticking the type can reach, which leaves out what belongs to someone else. */
  const isAll = tickableSelected === tickable
  /** With nothing found yet, the box says whether new items of the type will come over. */
  const isEmpty = blocked === null && found === 0
  const takesNew = counts.mode === 'all_except_excluded'
  const canOpen =
    destination?.type === 'meeting' || destination?.type === 'sim_link' || Boolean(destination?.id)

  const describeCount = () => {
    if (found === 0) return 'None'
    if (hasImported && selected > 0) {
      const done = Math.min(selected, importedSelected)
      return `${formatCount(done)} of ${formatCount(selected)} imported`
    }
    if (hasImported) {
      return imported > 0 ? `${formatCount(imported)} imported` : `${formatCount(found)} found`
    }
    return selected > 0 && selected < found
      ? `${formatCount(selected)} of ${formatCount(found)}`
      : formatCount(found)
  }

  return (
    <li>
      <Expandable expanded={open && canChoose}>
        <div className='flex items-start gap-2'>
          <Checkbox
            className='mt-0.5'
            aria-label={`Import ${label}`}
            checked={isEmpty ? takesNew : canChoose && selected > 0 && (isAll || 'indeterminate')}
            disabled={!(isEmpty || (canChoose && (tickable > 0 || selected > 0)))}
            onCheckedChange={() => onTickAll(isEmpty ? !takesNew : !isAll)}
          />
          <button
            type='button'
            className={cn(
              'grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 text-left text-sm disabled:cursor-default sm:grid-cols-[minmax(0,1fr)_152px] sm:grid-rows-[auto_1fr]',
              focusRingOutsetClass
            )}
            aria-expanded={open && canChoose}
            disabled={!canChoose}
            onClick={() => setOpen(!open)}
          >
            <span className={canChoose ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'}>
              {label}
            </span>
            <span
              className={cn(
                'text-right sm:row-span-2',
                canChoose ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
              )}
            >
              {describeCount()}
              {hasImported && deleted > 0 && (
                <span className='block text-caption text-[var(--text-muted)]'>
                  {formatCount(deleted)} deleted in Sim
                </span>
              )}
              {hasImported && blocked === null && failed > 0 && (
                <span className='block text-caption text-[var(--text-error)]'>
                  {formatCount(failed)} failed
                </span>
              )}
            </span>
            <span className='text-caption text-pretty text-[var(--text-muted)] max-sm:col-span-2'>
              {(blocked !== null
                ? [blocked]
                : [
                    detail,
                    notImportable > 0 && describeNotImportable(section, notImportable),
                    unopened > 0 && describeUnopened(section, unopened),
                    found > 0 && counts.ownersUnknown && describeOwnersUnknown(selected),
                  ]
              )
                .filter(Boolean)
                .join('. ')}
            </span>
          </button>
          <span
            className={cn(
              'flex h-5 w-32 shrink-0 items-center text-sm text-[var(--text-muted)] max-sm:hidden',
              canOpen && '-ml-2 w-34'
            )}
          >
            <Destination organizationId={organizationId} destination={destination}>
              {landsIn}
            </Destination>
          </span>
          <button
            type='button'
            tabIndex={-1}
            aria-hidden
            className={cn('mt-0.75 shrink-0', !canChoose && 'invisible')}
            onClick={() => setOpen(!open)}
          >
            <ChevronDown
              className={cn(
                'size-3.5 text-[var(--text-icon)] transition-transform',
                open && canChoose && 'rotate-180'
              )}
            />
          </button>
        </div>
        {canOpen && (
          <div className='pt-2 pl-6 sm:hidden'>
            <Destination organizationId={organizationId} destination={destination}>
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
    <ul className='flex flex-col gap-6'>
      {sectionsOf(state).map((section) => {
        const counts = report.sections.find((row) => row.section === section)
        if (!counts) return null
        return (
          <SectionRow
            key={section}
            organizationId={organizationId}
            section={section}
            counts={counts}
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
        )
      })}
    </ul>
  )
}

interface KeepImportingProps {
  organizationId: string
  state: GleanImport
  report: GleanImportReport
}

/** The person's own say in what comes over by itself. An admin decides how often. */
export function KeepImporting({ organizationId, state, report }: KeepImportingProps) {
  const update = useUpdateGleanImportSelection(organizationId)
  const someDeselected = report.sections.some(({ found, selected }) => selected < found)
  return (
    <SettingsSection label='Updates'>
      <SettingsRow
        label='Keep importing'
        htmlFor='glean-keep-importing'
        description={`New and changed items sync ${describeInterval(state.syncIntervalMinutes).toLowerCase()}${someDeselected ? ". Deselected items aren't imported" : ''}`}
      >
        <Switch
          id='glean-keep-importing'
          checked={state.keepImporting}
          onCheckedChange={(checked) => update.mutate({ body: { keepImporting: checked } })}
        />
      </SettingsRow>
    </SettingsSection>
  )
}
