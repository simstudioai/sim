'use client'

import { useState } from 'react'
import { ActivityRow, Badge, ChipTag } from '@sim/emcn'
import { Database, Plus } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryState } from 'nuqs'
import type { ListedDataDrain } from '@/lib/api/contracts/data-drains'
import {
  dataDrainIdParam,
  dataDrainIdUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import type { SettingsAction } from '@/app/workspace/[workspaceId]/settings/components/settings-header/settings-header'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { DataDrainCreate } from '@/ee/data-drains/components/data-drain-create'
import { DataDrainDetail } from '@/ee/data-drains/components/data-drain-detail'
import { useDataDrains } from '@/ee/data-drains/hooks/data-drains'
import { CADENCE_LABELS, DESTINATION_LABELS, SOURCE_LABELS } from '@/ee/data-drains/labels'

interface DataDrainsSettingsProps {
  organizationId: string
}

/** Marks a drain that is off or keeps failing. */
function drainStatus(drain: ListedDataDrain) {
  if (!drain.enabled) return <ChipTag variant='gray'>Disabled</ChipTag>
  return drain.failing ? (
    <Badge variant='red' size='sm' dot>
      Failing
    </Badge>
  ) : undefined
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
      ) : isPending ? null : (
        <>
          {query && filteredDrains.length === 0 && (drains?.length ?? 0) > 0 ? (
            <SettingsEmptyState variant='inline'>
              No drains found matching "{searchTerm}"
            </SettingsEmptyState>
          ) : (
            <SettingsList title='Data drains' empty='No data drains yet'>
              {filteredDrains.map((drain) => (
                <ActivityRow
                  key={drain.id}
                  density='comfortable'
                  leading={<Database />}
                  title={drain.name}
                  detail={
                    <>
                      {`${SOURCE_LABELS[drain.source]} → ${DESTINATION_LABELS[drain.destinationType]} · ${CADENCE_LABELS[drain.scheduleCadence]} · `}
                      <span suppressHydrationWarning>
                        {drain.lastRunAt
                          ? `Last run ${new Date(drain.lastRunAt).toLocaleDateString()}`
                          : 'Never run'}
                      </span>
                    </>
                  }
                  textMetadata={drainStatus(drain)}
                  onOpen={() => void setSelectedDrainId(drain.id)}
                />
              ))}
            </SettingsList>
          )}
        </>
      )}
    </SettingsPanel>
  )
}
