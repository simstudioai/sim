'use client'

import { useState } from 'react'
import { Badge, ChipTag } from '@sim/emcn'
import { Database, Plus } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryState } from 'nuqs'
import type { DataDrain } from '@/lib/api/contracts/data-drains'
import {
  dataDrainIdParam,
  dataDrainIdUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import type { SettingsAction } from '@/app/workspace/[workspaceId]/settings/components/settings-header/settings-header'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { DataDrainCreate } from '@/ee/data-drains/components/data-drain-create'
import { DataDrainDetail } from '@/ee/data-drains/components/data-drain-detail'
import { useDataDrainRuns, useDataDrains } from '@/ee/data-drains/hooks/data-drains'
import { CADENCE_LABELS, DESTINATION_LABELS, SOURCE_LABELS } from '@/ee/data-drains/labels'
import { FAILING_RUN_THRESHOLD } from '@/ee/data-drains/lib/limits'

interface DataDrainsSettingsProps {
  organizationId: string
}

interface DrainBadgeProps {
  organizationId: string
  drain: DataDrain
}

/**
 * Marks a drain that is off or keeps failing. A healthy drain's last success is later than its last
 * run's start, so only a drain without one has its recent runs read.
 */
function DrainBadge({ organizationId, drain }: DrainBadgeProps) {
  const lastRunSucceeded =
    drain.lastRunAt === null ||
    (drain.lastSuccessAt !== null && drain.lastSuccessAt >= drain.lastRunAt)
  /** One more than the threshold, because the newest run may still be going. */
  const { data: runs } = useDataDrainRuns(
    drain.enabled && !lastRunSucceeded ? organizationId : undefined,
    drain.id,
    FAILING_RUN_THRESHOLD + 1
  )
  if (!drain.enabled) return <ChipTag variant='gray'>Disabled</ChipTag>
  if (lastRunSucceeded) return null
  const finished = (runs ?? [])
    .filter((run) => run.status !== 'running')
    .slice(0, FAILING_RUN_THRESHOLD)
  const failing =
    finished.length === FAILING_RUN_THRESHOLD && finished.every((run) => run.status === 'failed')
  return failing ? (
    <Badge variant='red' size='sm' dot>
      Failing
    </Badge>
  ) : null
}

export function DataDrainsSettings({ organizationId }: DataDrainsSettingsProps) {
  const { data: drains, isPending, error } = useDataDrains(organizationId)

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [selectedDrainId, setSelectedDrainId] = useQueryState(dataDrainIdParam.key, {
    ...dataDrainIdParam.parser,
    ...dataDrainIdUrlKeys,
  })
  /** The create flow has no entity id and is not deep-linkable — stays local. */
  const [isCreating, setIsCreating] = useState(false)

  const selectedDrain = selectedDrainId ? drains?.find((d) => d.id === selectedDrainId) : undefined

  const closeDetail = () => {
    setIsCreating(false)
    void setSelectedDrainId(null, { history: 'replace' })
  }

  const query = searchTerm.trim().toLowerCase()
  const filteredDrains = !query
    ? (drains ?? [])
    : (drains ?? []).filter((drain) =>
        [
          drain.name,
          SOURCE_LABELS[drain.source],
          DESTINATION_LABELS[drain.destinationType],
          CADENCE_LABELS[drain.scheduleCadence],
        ].some((value) => value.toLowerCase().includes(query))
      )

  const actions: SettingsAction[] = [
    {
      text: 'Create drain',
      icon: Plus,
      variant: 'primary',
      onSelect: () => setIsCreating(true),
      disabled: isPending,
    },
  ]

  /**
   * Hold the first paint while a deep-linked id could still resolve, so a valid
   * link never flashes the list before jumping to it. A dead id still falls back
   * to the list.
   */
  if (selectedDrainId !== null && isPending) return null

  if (isCreating) {
    return (
      <DataDrainCreate
        organizationId={organizationId}
        onBack={() => setIsCreating(false)}
        onCreated={(drainId) => {
          setIsCreating(false)
          void setSelectedDrainId(drainId)
        }}
      />
    )
  }

  if (selectedDrain) {
    return (
      <DataDrainDetail
        key={selectedDrain.id}
        organizationId={organizationId}
        drain={selectedDrain}
        onBack={closeDetail}
      />
    )
  }

  return (
    <SettingsPanel
      actions={actions}
      search={{
        value: searchTerm,
        onChange: setSearchTerm,
        placeholder: 'Search data drains...',
        disabled: isPending,
      }}
    >
      {error ? (
        <SettingsEmptyState>
          {getErrorMessage(error, "Couldn't load data drains")}
        </SettingsEmptyState>
      ) : isPending ? null : drains && drains.length > 0 ? (
        <div className={RESOURCE_LIST_STACK}>
          {filteredDrains.map((drain) => (
            <SettingsResourceRow
              key={drain.id}
              icon={<Database className='text-[var(--text-icon)]' />}
              iconFilled
              title={drain.name}
              description={
                <>
                  {`${SOURCE_LABELS[drain.source]} → ${DESTINATION_LABELS[drain.destinationType]} · ${CADENCE_LABELS[drain.scheduleCadence]} · `}
                  <span suppressHydrationWarning>
                    {drain.lastRunAt
                      ? `Last run ${new Date(drain.lastRunAt).toLocaleDateString()}`
                      : 'Never run'}
                  </span>
                </>
              }
              onClick={() => void setSelectedDrainId(drain.id)}
              clickLabel={`Open ${drain.name}`}
              navigable
              badge={<DrainBadge organizationId={organizationId} drain={drain} />}
            />
          ))}
          {filteredDrains.length === 0 && (
            <SettingsEmptyState variant='inline'>
              No drains found matching "{searchTerm}"
            </SettingsEmptyState>
          )}
        </div>
      ) : (
        <SettingsEmptyState>No data drains yet</SettingsEmptyState>
      )}
    </SettingsPanel>
  )
}
