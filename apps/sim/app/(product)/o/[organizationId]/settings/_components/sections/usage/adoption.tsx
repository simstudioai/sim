'use client'

import { Avatar } from '@sim/emcn/avatar'
import { TrendChart } from '@sim/emcn/chart/charts'
import { DataTable, MetricGroup, TableLabel } from '@sim/emcn/data-display'
import { Menu } from '@sim/emcn/menu'
import { OverflowText } from '@sim/emcn/overflow-text'
import { Pagination } from '@sim/emcn/pagination'
import { FailureNotice } from '@sim/emcn/status'
import {
  ADOPTION_DIMENSION_OPTIONS,
  ADOPTION_MEMBER_SORT_OPTIONS,
  ADOPTION_SURFACE_COLUMNS,
  useAdoptionBreakdown,
  useAdoptionMembers,
  useAdoptionSummary,
  useUsageView,
} from '@/app/(product)/_lib/data/usage'
import styles from '@/app/(product)/o/[organizationId]/settings/_components/sections/usage/usage-section.module.css'

const SURFACE_COLUMNS = [
  { key: 'surface', label: 'Surface', kind: 'text', primary: true },
  { key: 'activeMembers', label: 'Active members', kind: 'number' },
  { key: 'uses', label: 'Uses', kind: 'number' },
] as const

const MEMBER_COLUMNS = [
  { key: 'member', label: 'Member', kind: 'text', primary: true },
  { key: 'department', label: 'Department', kind: 'text', dropOrder: 1 },
  { key: 'daysActive', label: 'Days active', kind: 'number' },
  // After Department, the surfaces give way from the last.
  ...ADOPTION_SURFACE_COLUMNS.map(
    (column, index) =>
      ({
        ...column,
        kind: 'number',
        dropOrder: 1 + ADOPTION_SURFACE_COLUMNS.length - index,
      }) as const
  ),
  { key: 'lastActive', label: 'Last active in period', kind: 'text' },
] as const

/**
 * Insights' Adoption tab: who is active and on which Sim surfaces in the period, each member's use,
 * and adoption by department or Search MCP tool and client.
 */
export function AdoptionPanel({ organizationId }: { organizationId: string }) {
  const { window, adoptionSort, adoptionPage, adoptionDimension, setState } = useUsageView()
  const summary = useAdoptionSummary(organizationId, window)
  const members = useAdoptionMembers(organizationId, window, adoptionSort, adoptionPage)
  const breakdown = useAdoptionBreakdown(organizationId, window, adoptionDimension)
  return (
    <>
      <section className={styles.block} aria-label='Adoption'>
        <h2 data-type='T043'>Adoption</h2>
        {summary.failed ? (
          <FailureNotice message='Couldn’t load adoption.' onRetry={summary.retry} />
        ) : summary.pending ? null : (
          <>
            <MetricGroup metrics={summary.metrics} />
            <div className={styles.captioned}>
              <TrendChart title='Daily active members' points={summary.points} />
              <p className={styles.muted} data-type='T043'>
                {summary.chartNote}
              </p>
            </div>
            <DataTable title='Surfaces' columns={SURFACE_COLUMNS} rows={summary.surfaces} />
          </>
        )}
      </section>
      <section className={styles.block} aria-label='Members'>
        {members.failed ? (
          <FailureNotice message='Couldn’t load members.' onRetry={members.retry} />
        ) : (
          <DataTable
            title='Members'
            empty={members.rows ? 'No members in this period' : ''}
            control={
              <Menu
                label='Sort members by'
                icon='I050'
                options={ADOPTION_MEMBER_SORT_OPTIONS}
                value={adoptionSort}
                onValueChange={(value) =>
                  void setState({ adoptionSort: value as typeof adoptionSort, adoptionPage: 0 })
                }
              />
            }
            columns={MEMBER_COLUMNS}
            rows={(members.rows ?? []).map((row) => ({
              id: row.id,
              values: row.values,
              cells: {
                member: (
                  <TableLabel
                    leading={<Avatar size='inline' name={row.name} src={row.image} />}
                    compactDetail={row.email}
                  >
                    <OverflowText text={row.name}>{row.name}</OverflowText>
                  </TableLabel>
                ),
              },
            }))}
          />
        )}
        {(adoptionPage > 0 || members.hasMore) && (
          <Pagination
            label='Member pages'
            page={adoptionPage + 1}
            hasNext={members.hasNext}
            disabled={members.loading}
            onPageChange={(page) => void setState({ adoptionPage: page - 1 })}
          />
        )}
        {members.capped && (
          <p className={styles.muted} data-type='T043'>
            The list and the CSV export both stop at 10,000 members.
          </p>
        )}
      </section>
      <section className={styles.block} aria-label='Breakdown'>
        {breakdown.failed ? (
          <FailureNotice message='Couldn’t load the breakdown.' onRetry={breakdown.retry} />
        ) : (
          <DataTable
            title='Breakdown'
            empty={breakdown.rows ? 'No activity in this period' : ''}
            control={
              <Menu
                label='Group adoption by'
                icon='columns'
                options={ADOPTION_DIMENSION_OPTIONS}
                value={adoptionDimension}
                onValueChange={(value) =>
                  void setState({ adoptionDimension: value as typeof adoptionDimension })
                }
              />
            }
            columns={breakdown.columns}
            rows={breakdown.rows ?? []}
          />
        )}
        {breakdown.truncated && (
          <p className={styles.muted} data-type='T043'>
            Showing the 500 largest groups.
          </p>
        )}
      </section>
    </>
  )
}
