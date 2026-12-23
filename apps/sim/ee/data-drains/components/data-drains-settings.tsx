'use client'

import { ActivityRow, Badge, EmptyLine } from '@sim/emcn'
import { Database, Plus } from '@sim/emcn/icons'
import { formatDay } from '@sim/utils/formatting'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { ListedDataDrain } from '@/lib/api/contracts/data-drains'
import { dataDrainIdParam } from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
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
  if (!drain.enabled) return <Badge>Disabled</Badge>
  return drain.failing ? (
    <Badge variant='red' dot>
      Failing
    </Badge>
  ) : undefined
}

export function DataDrainsSettings({ organizationId }: DataDrainsSettingsProps) {
  const drainsQuery = useDataDrains(organizationId)
  const { isPending, error, isFetching, refetch } = drainsQuery
  const loadBlocked = isBlockingQueryError(drainsQuery)
  const drains = loadBlocked ? undefined : drainsQuery.data

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const drainView = useSettingsSubview({
    idParam: dataDrainIdParam.key,
    createParam: 'createDrain',
  })
  const selectedDrainId = drainView.id

  const selectedDrain = selectedDrainId ? drains?.find((d) => d.id === selectedDrainId) : undefined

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

  const actions: SettingsAction[] = drains
    ? [{ label: 'New drain', icon: Plus, variant: 'primary', onSelect: drainView.create }]
    : []

  /**
   * Hold the first paint while a deep-linked id could still resolve, so a valid
   * link never flashes the list before jumping to it. A dead id still falls back
   * to the list.
   */
  if ((selectedDrainId !== null || drainView.creating) && isPending) return null

  if (drainView.creating) {
    return (
      <DataDrainCreate
        organizationId={organizationId}
        onBack={drainView.close}
        onCreated={drainView.showCreated}
      />
    )
  }

  if (selectedDrain) {
    return (
      <DataDrainDetail
        key={selectedDrain.id}
        organizationId={organizationId}
        drain={selectedDrain}
        onBack={drainView.close}
      />
    )
  }

  const loadError = error && (
    <SettingsQueryErrorState
      error={error}
      fallback="Couldn't load data drains"
      isRetrying={isFetching}
      onRetry={() => void refetch()}
    />
  )

  return (
    <SettingsPanel
      actions={actions}
      search={{
        value: searchTerm,
        onChange: setSearchTerm,
        placeholder: 'Search data drains…',
      }}
    >
      {!loadBlocked && loadError}
      {drains && query && filteredDrains.length === 0 ? (
        <EmptyLine>No matching data drains</EmptyLine>
      ) : (
        <SettingsList
          empty={isPending ? undefined : 'No data drains yet'}
          status={loadBlocked ? loadError : undefined}
        >
          {filteredDrains.map((drain) => (
            <ActivityRow
              key={drain.id}
              leading={<Database />}
              title={drain.name}
              detail={
                <>
                  {`${SOURCE_LABELS[drain.source]} → ${DESTINATION_LABELS[drain.destinationType]} · ${CADENCE_LABELS[drain.scheduleCadence]} · `}
                  <span suppressHydrationWarning>
                    {drain.lastRunAt ? `Last run ${formatDay(drain.lastRunAt)}` : 'Never run'}
                  </span>
                </>
              }
              textMetadata={drainStatus(drain)}
              onOpen={() => drainView.open(drain.id)}
            />
          ))}
        </SettingsList>
      )}
    </SettingsPanel>
  )
}
