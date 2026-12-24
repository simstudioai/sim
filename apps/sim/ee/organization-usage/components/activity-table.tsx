'use client'

import {
  activityListClass,
  Avatar,
  Chip,
  OverflowText,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@sim/emcn'
import { formatCount, formatDuration } from '@sim/utils/formatting'
import type { OrganizationActivityBreakdown } from '@/lib/api/contracts/organization-activity'
import type { ActivityDimension } from '@/lib/billing/core/organization-activity'
import { formatPercent } from '@/ee/organization-usage/components/activity-summary'

interface ActivityTableProps {
  rows: OrganizationActivityBreakdown['rows']
  dimension: ActivityDimension
  onSelectWorkspace(id: string): void
}

const DIMENSION_LABELS: Record<ActivityDimension, string> = {
  workspace: 'Workspace',
  workflow: 'Workflow',
  member: 'Member',
  trigger: 'Trigger',
}

export function ActivityTable({ rows, dimension, onSelectWorkspace }: ActivityTableProps) {
  const isMember = dimension === 'member'
  return (
    <div className={activityListClass}>
      <Table variant='list'>
        <TableHeader>
          <TableRow>
            <TableHead scope='col'>{DIMENSION_LABELS[dimension]}</TableHead>
            {!isMember && (
              <TableHead scope='col' className='text-right whitespace-nowrap'>
                Workflow runs
              </TableHead>
            )}
            {(isMember || dimension === 'workspace') && (
              <TableHead scope='col' className='text-right whitespace-nowrap'>
                Chat runs
              </TableHead>
            )}
            {!isMember && (
              <>
                {dimension !== 'workspace' && (
                  <TableHead scope='col' className='text-right'>
                    Failed
                  </TableHead>
                )}
                <TableHead scope='col' className='text-right whitespace-nowrap'>
                  Failure rate
                </TableHead>
                <TableHead scope='col' className='text-right whitespace-nowrap'>
                  Avg. duration
                </TableHead>
              </>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell className='max-w-55'>
                {dimension === 'workspace' && row.workspaceId ? (
                  <Chip
                    onClick={() => {
                      if (row.workspaceId) onSelectWorkspace(row.workspaceId)
                    }}
                    className='max-w-full'
                  >
                    {row.label}
                  </Chip>
                ) : (
                  <div className='flex min-w-0 items-center gap-2'>
                    {isMember && <Avatar size='xs' name={row.label} src={row.image} aria-hidden />}
                    <OverflowText
                      label={row.label}
                      className='text-sm text-[var(--text-primary)]'
                    />
                  </div>
                )}
                {dimension === 'workflow' && row.workspaceName && (
                  <OverflowText
                    label={row.workspaceName}
                    className='text-caption text-[var(--text-muted)]'
                  />
                )}
              </TableCell>
              {!isMember && (
                <TableCell className='text-right tabular-nums'>
                  {formatCount(row.workflowRuns)}
                </TableCell>
              )}
              {(isMember || dimension === 'workspace') && (
                <TableCell className='text-right tabular-nums'>
                  {formatCount(row.chatRuns)}
                </TableCell>
              )}
              {!isMember && (
                <>
                  {dimension !== 'workspace' && (
                    <TableCell className='text-right tabular-nums'>
                      {formatCount(row.failed)}
                    </TableCell>
                  )}
                  <TableCell className='text-right tabular-nums'>
                    {formatPercent(row.failureRate)}
                  </TableCell>
                  <TableCell className='text-right whitespace-nowrap tabular-nums'>
                    {row.averageDurationMs === null
                      ? '—'
                      : row.averageDurationMs === 0
                        ? '0 ms'
                        : formatDuration(row.averageDurationMs, { precision: 2 })}
                  </TableCell>
                </>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
