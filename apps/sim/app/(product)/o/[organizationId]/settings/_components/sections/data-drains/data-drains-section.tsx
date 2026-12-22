'use client'

import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { SearchField } from '@sim/emcn/search-field'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRead } from '@/app/(product)/_components/settings-parts/settings-read'
import {
  CADENCE_LABELS,
  type DataDrain,
  DESTINATION_LABELS,
  SOURCE_LABELS,
  useDataDrains,
  useSettingsSearch,
} from '@/app/(product)/_lib/data/data-drains'
import { useSettingsSubview } from '@/app/(product)/_lib/data/settings-subview'
import { formatTimestamp } from '@/app/(product)/_lib/shared/time'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'
import { DrainCreate } from '@/app/(product)/o/[organizationId]/settings/_components/sections/data-drains/drain-create'
import { DrainDetail } from '@/app/(product)/o/[organizationId]/settings/_components/sections/data-drains/drain-detail'

export default function DataDrainsSection({ organization }: SettingsSectionProps) {
  const organizationId = organization.organization.id
  const drainsQuery = useDataDrains(organizationId)
  const { data: drains, isPending } = drainsQuery
  const [search, setSearch] = useSettingsSearch()
  const subview = useSettingsSubview({ idParam: 'data-drain-id', createParam: 'create-data-drain' })
  const selected = subview.id ? drains?.find((drain) => drain.id === subview.id) : undefined

  /** A valid deep link never flashes the list before jumping to it; a dead id falls back to it. */
  if (subview.id !== null && isPending) return null

  if (subview.creating) {
    return (
      <DrainCreate
        organizationId={organizationId}
        onBack={subview.close}
        onCreated={subview.showCreated}
      />
    )
  }
  if (selected) {
    return (
      <DrainDetail
        key={selected.id}
        organizationId={organizationId}
        drain={selected}
        onBack={subview.close}
      />
    )
  }

  const query = search.trim().toLowerCase()
  const filtered = (drains ?? []).filter(
    (drain) =>
      !query ||
      [
        drain.name,
        SOURCE_LABELS[drain.source],
        DESTINATION_LABELS[drain.destinationType],
        CADENCE_LABELS[drain.scheduleCadence],
      ].some((value) => value.toLowerCase().includes(query))
  )

  const drainRow = (drain: DataDrain) => (
    <ActivityRow
      key={drain.id}
      density='comfortable'
      title={drain.name}
      detail={`${SOURCE_LABELS[drain.source]} → ${DESTINATION_LABELS[drain.destinationType]} · ${CADENCE_LABELS[drain.scheduleCadence]} · ${drain.lastRunAt ? `Last run ${formatTimestamp(new Date(drain.lastRunAt).getTime())}` : 'Never run'}`}
      onOpen={() => subview.open(drain.id)}
    />
  )

  return (
    <SectionStack>
      <SettingsPageHeader
        actions={
          <Button iconLeft='I074' onClick={subview.create}>
            Create drain
          </Button>
        }
      />
      {drains && drains.length > 0 && (
        <ControlBar
          search={
            <SearchField
              variant='quiet'
              label='Search data drains'
              placeholder='Search data drains…'
              value={search}
              onValueChange={setSearch}
            />
          }
        />
      )}
      <SettingsRead query={drainsQuery} failureMessage='Failed to load data drains'>
        {(drains) => (
          <>
            <SettingsList
              title='Enabled'
              empty={
                drains.length === 0
                  ? 'No data drains yet'
                  : query
                    ? 'No matching data drains'
                    : 'No enabled drains yet'
              }
            >
              {filtered.filter((drain) => drain.enabled).map(drainRow)}
            </SettingsList>
            {filtered.some((drain) => !drain.enabled) && (
              <SettingsList title='Disabled' empty='No disabled drains'>
                {filtered.filter((drain) => !drain.enabled).map(drainRow)}
              </SettingsList>
            )}
          </>
        )}
      </SettingsRead>
    </SectionStack>
  )
}
