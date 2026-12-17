'use client'

import { Fragment, useEffect, useRef, useState } from 'react'
import { Chip, ChipLink, cn, Expandable, ExpandableContent, OverflowText } from '@sim/emcn'
import { ChevronDown } from '@sim/emcn/icons'
import type { GleanImportItem, GleanImportReport } from '@/lib/api/contracts/glean-import'
import { GLEAN_AGENT_STEPS, type GleanAgentStep } from '@/lib/glean/import/ledger'
import { workspaceResourcePath } from '@/lib/resources'
import { describeAgentStep } from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { GleanSourceLink } from '@/app/o/[organizationId]/settings/components/glean-import/glean-source-link'
import { LoadFailed } from '@/app/o/[organizationId]/settings/components/glean-import/notice'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useGleanImportItems, useUpdateGleanImportItem } from '@/hooks/queries/glean-import'

interface StepItemProps {
  organizationId: string
  step: GleanAgentStep
  item: GleanImportItem
  /** The person's own, where the files are. Null when they have none now. */
  workspaceId: string | null
  /** Called at once, while the button can still be found among the others. True when it was the last. */
  onPress: (button: HTMLButtonElement) => boolean
  onDone: (title: string) => void
}

function StepItem({ organizationId, step, item, workspaceId, onPress, onDone }: StepItemProps) {
  const finish = useUpdateGleanImportItem(organizationId)
  const title = item.title || 'Untitled'
  /** Until the list is read again and it goes away. A newer version takes its place in the same row. */
  const isFinished = finish.isSuccess && finish.variables.version === item.version
  const buttonRef = useRef<HTMLButtonElement>(null)
  /** Where the keyboard went when no other agent was left to go on to. */
  const wentToRef = useRef<Element | null>(null)

  // It stays when saving fails, so the keyboard comes back to it, unless the person has moved on.
  useEffect(() => {
    if (finish.isError && wentToRef.current === document.activeElement) buttonRef.current?.focus()
  }, [finish.isError])

  /** Beside a file the person changed is a copy with what is new in Glean, which is what is left. */
  const copyId = item.conflictObjectId
  const files = [
    ...(item.simObject ? [{ id: item.simObject.id, label: 'Open file' }] : []),
    ...(copyId ? [{ id: copyId, label: 'Open newer copy' }] : []),
  ]
  /** Both lists are shown as one, so what is not the person's own says so. Glean may not name who made it. */
  const whose =
    item.section === 'shared_agent' &&
    (item.previewNotes.find((note) => note.startsWith('Created by ')) ?? 'Shared with you')
  return (
    <li className='flex items-center justify-between gap-x-4 gap-y-1 py-1.5 text-sm max-sm:flex-col max-sm:items-stretch'>
      <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <OverflowText label={title} className='text-[var(--text-body)]' />
        {whose && <OverflowText label={whose} className='text-[var(--text-muted)] text-caption' />}
      </div>
      <div className='max-sm:-ml-2 flex shrink-0 flex-wrap items-center gap-1'>
        {workspaceId &&
          files.map(({ id, label }) => (
            <ChipLink
              key={id}
              href={workspaceResourcePath(workspaceId, 'file', id)}
              aria-label={`${label}: ${title}`}
            >
              {label}
            </ChipLink>
          ))}
        <GleanSourceLink item={item} />
        <Chip
          ref={buttonRef}
          variant='border'
          data-finish-step
          aria-label={`Done: ${title}`}
          disabled={finish.isPending || isFinished}
          onClick={(event) => {
            if (!item.version) return
            const wasLast = onPress(event.currentTarget)
            wentToRef.current = wasLast ? document.activeElement : null
            // Not `mutate`: this is gone by the end, and its callbacks with it. The hook says what failed.
            finish
              .mutateAsync({ itemId: item.id, completedStep: step, version: item.version })
              .then(
                () => onDone(title),
                () => {}
              )
          }}
        >
          Done
        </Chip>
      </div>
    </li>
  )
}

interface StepListProps {
  organizationId: string
  step: GleanAgentStep
  asOf: string
  workspaceId: string | null
  how: string
  onDone: (title: string) => void
  /** Moves the keyboard on when no agent here is left to go on to. */
  onLast: (isRowLeft: boolean) => void
}

/** The agents a step is left for: the person's own, then those shared with them. */
function StepList({ how, asOf, onLast, ...itemProps }: StepListProps) {
  const { organizationId, step } = itemProps
  const listRef = useRef<HTMLUListElement>(null)
  const own = useGleanImportItems(organizationId, { section: 'agent', filter: step, asOf })
  const shared = useGleanImportItems(organizationId, {
    section: 'shared_agent',
    filter: step,
    asOf,
  })
  const lists = [
    { name: 'your agents', list: own },
    { name: 'agents shared with you', list: shared },
  ]

  /** The button pressed goes away with its agent, so the keyboard moves on before it does. */
  const moveOn = (pressed: HTMLButtonElement): boolean => {
    const waiting = [
      ...(listRef.current?.querySelectorAll<HTMLButtonElement>(
        '[data-finish-step]:not(:disabled)'
      ) ?? []),
    ]
    const at = waiting.indexOf(pressed)
    const next = waiting[at + 1] ?? waiting[at - 1]
    if (next) next.focus()
    else onLast(lists.some(({ list }) => list.hasNextPage))
    return next === undefined
  }

  return (
    <div className='flex flex-col gap-2 border-[var(--border)] border-t bg-[var(--surface-2)] px-3 py-3'>
      <p className='text-pretty text-[var(--text-muted)] text-caption'>{how}</p>
      {lists.every(({ list }) => list.isPending) ? (
        <SettingsEmptyState variant='inline'>Loading</SettingsEmptyState>
      ) : (
        <ul ref={listRef} className='flex flex-col'>
          {lists.map(({ name, list }) => (
            <Fragment key={name}>
              {list.data?.pages.flatMap((page) =>
                page.items.map((item) => (
                  <StepItem key={item.id} item={item} onPress={moveOn} {...itemProps} />
                ))
              )}
              {list.isError && !list.isFetchNextPageError && (
                <li>
                  <LoadFailed
                    message={`Couldn't ${list.data ? 'refresh' : 'load'} ${name}`}
                    isRetrying={list.isFetching}
                    onRetry={() => void list.refetch()}
                  />
                </li>
              )}
              {(list.hasNextPage || list.isFetchNextPageError) && (
                <li>
                  <SettingsListPagination
                    {...list}
                    /** Asking for more would cut short the reading that takes a finished one off. */
                    isFetchingNextPage={list.isFetching}
                    fallback={`Couldn't load more of ${name}`}
                  />
                </li>
              )}
            </Fragment>
          ))}
        </ul>
      )}
    </div>
  )
}

interface StepRowProps extends Omit<StepListProps, 'how' | 'onDone' | 'onLast'> {
  count: number
  onDone: (message: string) => void
  /** Moves the keyboard on when this row goes away with its last agent. */
  onGone: (row: HTMLElement | null) => void
}

function StepRow({ count, onDone, onGone, ...listProps }: StepRowProps) {
  const rowRef = useRef<HTMLLIElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const { title, detail, how, done } = describeAgentStep(listProps.step, count)
  return (
    <li ref={rowRef} className='border-[var(--border)] border-b last:border-b-0'>
      <Expandable expanded={open}>
        <button
          ref={toggleRef}
          type='button'
          data-step-toggle
          className='flex w-full items-start gap-3 px-3 py-3 text-left text-sm'
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
            <span className='text-[var(--text-body)]'>{title}</span>
            <span className='text-pretty text-[var(--text-muted)] text-caption'>{detail}</span>
          </span>
          <ChevronDown
            className={cn(
              'mt-[3px] size-[14px] shrink-0 text-[var(--text-icon)] transition-transform',
              open && 'rotate-180'
            )}
          />
        </button>
        <ExpandableContent>
          <StepList
            {...listProps}
            how={how}
            onDone={(agent) => onDone(`${agent} ${done}`)}
            onLast={(isRowLeft) =>
              isRowLeft ? toggleRef.current?.focus() : onGone(rowRef.current)
            }
          />
        </ExpandableContent>
      </Expandable>
    </li>
  )
}

interface AgentStepsProps {
  organizationId: string
  workspaceId: string | null
  report: GleanImportReport
  asOf: string
}

/** What only the person can do about the agents that came over, each step with its agents. */
export function AgentSteps({ organizationId, workspaceId, report, asOf }: AgentStepsProps) {
  const [message, setMessage] = useState('')
  const messageRef = useRef<HTMLParagraphElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const steps = GLEAN_AGENT_STEPS.flatMap((step) => {
    const left = report.whatsLeft.find(({ action }) => action === step)
    return left ? [{ step, count: left.count }] : []
  })
  const focusAnotherRow = (gone: HTMLElement | null) => {
    const toggles = [
      ...(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-step-toggle]') ?? []),
    ]
    const other = toggles.find((toggle) => !gone?.contains(toggle))
    ;(other ?? messageRef.current)?.focus()
  }

  return (
    <>
      {/* Always here, so that what became of the last agent is still read out, and focus kept. */}
      <p ref={messageRef} tabIndex={-1} role='status' className='sr-only'>
        {message}
      </p>
      {steps.length > 0 && (
        <SettingsSection label='Left to do'>
          <ul ref={listRef} className='overflow-hidden rounded-lg border border-[var(--border)]'>
            {steps.map(({ step, count }) => (
              <StepRow
                key={step}
                organizationId={organizationId}
                step={step}
                count={count}
                asOf={asOf}
                workspaceId={workspaceId}
                onDone={setMessage}
                onGone={focusAnotherRow}
              />
            ))}
          </ul>
        </SettingsSection>
      )}
    </>
  )
}
