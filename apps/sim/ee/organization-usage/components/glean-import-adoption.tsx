'use client'

import { useState } from 'react'
import {
  Avatar,
  Badge,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipLink,
  ChipModalError,
  cn,
  DashboardMetric,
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
import type { GleanImportAdoptionMember } from '@/lib/api/contracts/glean-import'
import { formatDay, formatDaysLeft } from '@/lib/core/utils/date-display'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOptionalOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useUsageWindow } from '@/ee/organization-usage/hooks/use-usage-window'
import {
  useGleanImportAdoption,
  useGleanImportAdoptionMembers,
  useRemindGleanImportMembers,
} from '@/hooks/queries/glean-import'

const STATES = {
  imported: { label: 'Imported', variant: 'green' },
  connected: { label: 'Connected', variant: 'amber' },
  not_started: { label: 'Not started', variant: 'gray' },
} as const

const STATE_OPTIONS = [
  { value: 'all', label: 'Everyone' },
  { value: 'not_started', label: 'Not started' },
  { value: 'connected', label: 'Connected, not imported' },
  { value: 'imported', label: 'Imported' },
] as const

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
  const { data } = adoption
  if (isSetUp && !data && adoption.isError) {
    return (
      <SettingsSection label='Import from Glean'>
        <SettingsQueryErrorState
          variant='inline'
          error={adoption.error}
          fallback='Failed to load the Glean import'
          isRetrying={adoption.isFetching}
          onRetry={() => void adoption.refetch()}
        />
      </SettingsSection>
    )
  }
  if (!data?.shutoffAt) return null

  const isOver = new Date(data.shutoffAt) <= new Date()
  const left = data.members - data.imported
  const metrics = [
    { label: 'Imported', value: data.imported },
    { label: 'Connected, not imported', value: Math.max(0, data.connected - data.imported) },
    {
      label: 'Not started',
      value: Math.max(0, data.members - Math.max(data.connected, data.imported)),
    },
  ]
  const people = left === 1 ? '1 person' : `${left.toLocaleString()} people`

  return (
    <SettingsSection
      label='Import from Glean'
      action={
        <div className='flex items-center gap-1'>
          <ChipLink href={organizationRoutes(organizationId).gleanImportSetup}>
            Import settings
          </ChipLink>
          {left > 0 && !isOver && (
            <Chip
              variant='border'
              disabled={data.paused}
              onClick={() => {
                remind.reset()
                setIsConfirming(true)
              }}
            >
              Remind {people}
            </Chip>
          )}
        </div>
      }
    >
      <div className='flex flex-col gap-5'>
        {adoption.isError && (
          <SettingsQueryErrorState
            variant='inline'
            error={adoption.error}
            fallback='Failed to refresh the Glean import'
            isRetrying={adoption.isFetching}
            onRetry={() => void adoption.refetch()}
          />
        )}
        <p className='text-[var(--text-body)] text-sm'>
          {isOver
            ? `Glean shut off on ${formatDay(data.shutoffAt)}.`
            : `Glean shuts off on ${formatDay(data.shutoffAt)}, ${formatDaysLeft(data.shutoffAt)}.`}
          {data.paused && ' Importing is paused.'}
        </p>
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
        onOpenChange={(open) => {
          if (!remind.isPending) setIsConfirming(open)
        }}
        title={`Remind ${people}`}
        text='Everyone who has not imported yet gets an email with a link. Anyone reminded in the last 3 days is left out.'
        confirm={{
          label: 'Send reminders',
          pendingLabel: 'Sending',
          pending: remind.isPending,
          variant: 'primary',
          onClick: () =>
            remind.mutate(undefined, {
              onSuccess: ({ reminded, skipped }) => {
                setIsConfirming(false)
                toast.success(
                  `${reminded.toLocaleString()} reminded${skipped > 0 ? `, ${skipped.toLocaleString()} left out` : ''}`
                )
              },
            }),
        }}
      >
        <ChipModalError>{remind.error?.message}</ChipModalError>
      </ChipConfirmModal>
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
  const members = list.data?.pages.flatMap((page) => page.members)
  if (!members) {
    return list.isError ? (
      <SettingsQueryErrorState
        variant='inline'
        error={list.error}
        fallback='Failed to load members'
        isRetrying={list.isFetching}
        onRetry={() => void list.refetch()}
      />
    ) : (
      <SettingsEmptyState variant='inline'>Loading members</SettingsEmptyState>
    )
  }
  if (members.length === 0) {
    return <SettingsEmptyState variant='inline'>No one here.</SettingsEmptyState>
  }
  return (
    <>
      <div className={cn('-mx-2', scrollFadeXClass)} {...scrollFadeAttributes(edges)}>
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
                Daily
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
                  <TableCell className='max-w-[220px]'>
                    <div className='flex min-w-0 items-center gap-2.5'>
                      <Avatar size='xs' name={row.name} aria-hidden />
                      <div className='flex min-w-0 flex-col'>
                        <OverflowText
                          label={row.name}
                          className='text-[var(--text-body)] text-sm'
                        />
                        <OverflowText
                          label={row.email}
                          className='text-[var(--text-muted)] text-caption'
                        />
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={STATES[row.state].variant}
                      size='sm'
                      className='whitespace-nowrap'
                    >
                      {STATES[row.state].label}
                    </Badge>
                  </TableCell>
                  <TableCell className='whitespace-nowrap'>
                    {row.lastImportAt ? formatDay(row.lastImportAt) : '-'}
                  </TableCell>
                  <TableCell className='text-right tabular-nums'>
                    {hasImported ? row.importedCount.toLocaleString() : '-'}
                  </TableCell>
                  <TableCell
                    className={cn(
                      'text-right tabular-nums',
                      row.failedCount > 0 && 'text-[var(--text-error)]'
                    )}
                  >
                    {hasImported ? row.failedCount.toLocaleString() : '-'}
                  </TableCell>
                  <TableCell>{hasImported ? (row.keepImporting ? 'On' : 'Off') : '-'}</TableCell>
                  <TableCell className='whitespace-nowrap'>
                    {row.lastRemindedAt ? formatDay(row.lastRemindedAt) : '-'}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      {list.isError && !list.isFetchNextPageError && (
        <SettingsQueryErrorState
          variant='inline'
          error={list.error}
          fallback='Failed to refresh members'
          isRetrying={list.isFetching}
          onRetry={() => void list.refetch()}
        />
      )}
      <SettingsListPagination {...list} fallback='Failed to load more members' />
    </>
  )
}
