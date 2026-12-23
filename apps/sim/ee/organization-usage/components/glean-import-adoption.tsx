'use client'

import { useState } from 'react'
import {
  activityListClass,
  Avatar,
  Badge,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipLink,
  cn,
  DashboardMetric,
  EmptyLine,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeXClass,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toast,
  useScrollEdges,
} from '@sim/emcn'
import { formatDay } from '@sim/utils/formatting'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { GleanImportAdoptionMember } from '@/lib/api/contracts/glean-import'
import { countLabel } from '@/lib/core/utils/count-label'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOptionalOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useUsageWindow } from '@/ee/organization-usage/hooks/use-usage-window'
import {
  useGleanImportAdoption,
  useGleanImportAdoptionMembers,
  useRemindGleanImportMembers,
} from '@/hooks/queries/glean-import'

const STATES = {
  imported: { label: 'Imported', variant: 'green' },
  connected: { label: 'Started', variant: 'amber' },
  not_started: { label: 'Not started', variant: 'gray' },
} as const

const STATE_OPTIONS = [
  { value: 'all', label: 'Everyone' },
  { value: 'not_started', label: 'Not started' },
  { value: 'connected', label: 'Started, not imported' },
  { value: 'imported', label: 'Imported' },
] as const

const countPeople = (count: number) => countLabel(count, 'person', 'people')

interface GleanImportAdoptionProps {
  organizationId: string
}

/** Who has brought their Glean content over. Nothing here until an admin has set the import up. */
export function GleanImportAdoption({ organizationId }: GleanImportAdoptionProps) {
  /** Known on the organization's own pages; elsewhere only the request can tell. */
  const isSetUp = useOptionalOrganizationContext()?.gleanImportAvailable
  const adoption = useGleanImportAdoption(organizationId, { enabled: isSetUp !== false })
  const remind = useRemindGleanImportMembers(organizationId)
  const { gleanImportState: state, setState } = useUsageWindow()
  const [isConfirming, setIsConfirming] = useState(false)
  /** Kept as it was asked, since the counts change while the dialog closes. */
  const [toRemind, setToRemind] = useState(0)
  const loadBlocked = isBlockingQueryError(adoption)
  const data = loadBlocked ? undefined : adoption.data
  const loadError = adoption.error && (
    <SettingsQueryErrorState
      error={adoption.error}
      fallback="Couldn't load the Glean import"
      isRetrying={adoption.isFetching}
      onRetry={() => void adoption.refetch()}
    />
  )
  if (isSetUp && loadBlocked) return loadError
  if (isSetUp && adoption.isPending) return null
  if (!data || (!data.enabled && data.connected + data.imported === 0)) return null

  const left = data.members - data.imported
  const metrics = [
    { label: 'Imported', value: data.imported },
    { label: 'Started, not imported', value: Math.max(0, data.connected - data.imported) },
    {
      label: 'Not started',
      value: Math.max(0, data.members - Math.max(data.connected, data.imported)),
    },
  ]

  return (
    <SettingsSection
      label='Glean import'
      action={
        <div className='flex flex-wrap items-center justify-end gap-1'>
          <ChipLink href={organizationRoutes(organizationId).gleanImportSetup}>
            Import settings
          </ChipLink>
          {left > 0 && data.enabled && data.registered && (
            <Chip
              disabled={data.remindable === 0}
              onClick={() => {
                setToRemind(data.remindable)
                setIsConfirming(true)
              }}
            >
              {data.remindable === 0
                ? 'Everyone reminded'
                : `Remind ${countPeople(data.remindable)}`}
            </Chip>
          )}
        </div>
      }
    >
      <div className='flex flex-col gap-5'>
        {loadError}
        {(!data.enabled || !data.registered) && (
          <SettingsRow
            label='Status'
            description={
              data.enabled ? "Glean isn't set up, so nobody can sign in or import yet" : undefined
            }
          >
            <Badge>{data.enabled ? 'Not set up' : 'Off'}</Badge>
          </SettingsRow>
        )}
        <div className='grid grid-cols-[repeat(auto-fit,minmax(min(120px,100%),1fr))] gap-4'>
          {metrics.map((metric) => (
            <DashboardMetric key={metric.label} {...metric} />
          ))}
        </div>
        <div className='flex flex-col gap-3'>
          <ChipDropdown
            matchTriggerWidth={false}
            className='max-w-full self-start'
            options={STATE_OPTIONS}
            value={state}
            onChange={(value) => void setState({ gleanImportState: value as typeof state })}
            aria-label='Show members'
          />
          <AdoptionMembers
            organizationId={organizationId}
            state={state === 'all' ? undefined : state}
          />
        </div>
      </div>
      <ChipConfirmModal
        open={isConfirming}
        onOpenChange={setIsConfirming}
        title={`Remind ${countPeople(toRemind)}`}
        text='Everyone who has not imported yet gets an email with a link. Anyone reminded in the last 3 days is left out'
        confirm={{
          label: 'Send reminders',
          pendingLabel: 'Sending…',
          variant: 'primary',
          onClick: async () => {
            const { reminded, skipped } = await remind.mutateAsync()
            toast.success(
              `${reminded.toLocaleString()} reminded${skipped > 0 ? `, ${skipped.toLocaleString()} left out` : ''}`
            )
          },
        }}
      />
    </SettingsSection>
  )
}

interface AdoptionMembersProps {
  organizationId: string
  state: GleanImportAdoptionMember['state'] | undefined
}

function AdoptionMembers({ organizationId, state }: AdoptionMembersProps) {
  const list = useGleanImportAdoptionMembers(organizationId, state)
  const [table, setTable] = useState<HTMLTableElement | null>(null)
  const edges = useScrollEdges(table?.parentElement ?? null, { axis: 'x' })
  const members = isBlockingQueryError(list)
    ? undefined
    : list.data?.pages.flatMap((page) => page.members)
  if (!members) {
    return list.isError ? (
      <SettingsQueryErrorState
        error={list.error}
        fallback="Couldn't load members"
        isRetrying={list.isFetching}
        onRetry={() => void list.refetch()}
      />
    ) : null
  }
  const refreshError = list.isError && !list.isFetchNextPageError && (
    <SettingsQueryErrorState
      error={list.error}
      fallback="Couldn't refresh members"
      isRetrying={list.isFetching}
      onRetry={() => void list.refetch()}
    />
  )
  if (members.length === 0) {
    return refreshError || <EmptyLine>No matching members</EmptyLine>
  }
  return (
    <>
      <div className={cn(activityListClass, scrollFadeXClass)} {...scrollFadeAttributes(edges)}>
        <Table ref={setTable} variant='list'>
          <TableHeader>
            <TableRow>
              <TableHead scope='col'>Member</TableHead>
              <TableHead scope='col'>Status</TableHead>
              <TableHead scope='col' className='whitespace-nowrap'>
                Last import
              </TableHead>
              <TableHead scope='col' className='text-right'>
                Items
              </TableHead>
              <TableHead scope='col' className='text-right'>
                Failed
              </TableHead>
              <TableHead scope='col' className='whitespace-nowrap'>
                Keep importing
              </TableHead>
              <TableHead scope='col' className='whitespace-nowrap'>
                Reminded
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((row) => {
              const hasImported = row.state === 'imported'
              return (
                <TableRow key={row.userId}>
                  <TableCell className='max-w-55'>
                    <div className='flex min-w-0 items-center gap-2'>
                      <Avatar size='xs' name={row.name} aria-hidden />
                      <div className='flex min-w-0 flex-col'>
                        <OverflowText
                          label={row.name}
                          className='text-sm text-[var(--text-primary)]'
                        />
                        <OverflowText
                          label={row.email}
                          className='text-caption text-[var(--text-muted)]'
                        />
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATES[row.state].variant} className='whitespace-nowrap'>
                      {STATES[row.state].label}
                    </Badge>
                  </TableCell>
                  <TableCell className='whitespace-nowrap'>
                    {row.lastImportAt ? formatDay(row.lastImportAt) : '—'}
                  </TableCell>
                  <TableCell className='text-right tabular-nums'>
                    {hasImported ? row.importedCount.toLocaleString() : '—'}
                  </TableCell>
                  <TableCell className='text-right tabular-nums'>
                    {/* On a child, since the table sets the color of its cells. */}
                    <span className={cn(row.failedCount > 0 && 'text-[var(--text-error)]')}>
                      {hasImported ? row.failedCount.toLocaleString() : '—'}
                    </span>
                  </TableCell>
                  <TableCell>{hasImported ? (row.keepImporting ? 'On' : 'Off') : '—'}</TableCell>
                  <TableCell className='whitespace-nowrap'>
                    {row.lastRemindedAt ? formatDay(row.lastRemindedAt) : '—'}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      {refreshError}
      <SettingsListPagination {...list} fallback="Couldn't load more members" />
    </>
  )
}
