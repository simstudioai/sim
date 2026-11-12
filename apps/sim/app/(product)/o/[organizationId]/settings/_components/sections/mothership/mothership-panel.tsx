'use client'

import { useState } from 'react'
import { ChoiceMenu } from '@sim/emcn/menu/choice-menu'
import { DateRangePicker } from '@sim/emcn/picker/date-picker'
import { ContentTabs } from '@sim/emcn/tabs/content-tabs'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  MOTHERSHIP_ENVIRONMENTS,
  MOTHERSHIP_VIEWS,
  useMothershipView,
} from '@/app/(product)/_lib/data/mothership-admin'
import { useFixtureSettingsActions } from '@/app/(product)/_lib/data/settings-providers'
import { MothershipByok } from '@/app/(product)/o/[organizationId]/settings/_components/sections/mothership/mothership-byok'
import { MothershipLicenses } from '@/app/(product)/o/[organizationId]/settings/_components/sections/mothership/mothership-licenses'
import { MothershipOverview } from '@/app/(product)/o/[organizationId]/settings/_components/sections/mothership/mothership-overview'

interface MothershipPanelProps {
  referenceTime: number
}

function lastWeek(referenceTime: number) {
  const minute = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 16)
  return { start: minute(referenceTime - 7 * 86400000), end: minute(referenceTime) }
}

export function MothershipPanel({ referenceTime }: MothershipPanelProps) {
  const view = useMothershipView()
  const { tab, env, change } = view
  const actions = useFixtureSettingsActions()
  const [defaultRange] = useState(() => lastWeek(actions?.referenceTime ?? referenceTime))
  const range =
    view.start !== null && view.end !== null ? { start: view.start, end: view.end } : defaultRange
  const validRange =
    range.start <= range.end &&
    [range.start, range.end].every((date) => Number.isFinite(Date.parse(`${date}Z`)))
  const panels = {
    overview: (
      <SectionStack>
        <DateRangePicker
          label='Reporting period (UTC)'
          withTime
          value={range}
          error={validRange ? undefined : 'Choose an end time after the start'}
          onValueChange={(next) => {
            if (next) view.setRange(next)
          }}
        />
        {validRange && (
          <MothershipOverview
            env={env}
            start={new Date(`${range.start}Z`).toISOString()}
            end={new Date(`${range.end}Z`).toISOString()}
            page={view.page}
            selected={view.request}
            onPageChange={view.setPage}
            onOpenRequest={view.openRequest}
            onCloseRequest={view.closeRequest}
          />
        )}
      </SectionStack>
    ),
    licenses: <MothershipLicenses key={env} env={env} />,
    byok: <MothershipByok />,
  }
  return (
    <ContentTabs
      label='Mothership views'
      current={tab}
      onSelect={(id) => {
        const next = MOTHERSHIP_VIEWS.find(({ value }) => value === id)
        if (next) change({ tab: next.value })
      }}
      actions={
        <ChoiceMenu
          label='Environment'
          value={env}
          options={
            env === 'default'
              ? [{ value: 'default', label: 'Default' }, ...MOTHERSHIP_ENVIRONMENTS]
              : MOTHERSHIP_ENVIRONMENTS
          }
          onValueChange={(next) => {
            const option = MOTHERSHIP_ENVIRONMENTS.find(({ value }) => value === next)
            if (option && option.value !== env) change({ env: option.value })
          }}
        />
      }
      items={MOTHERSHIP_VIEWS.map((item) => ({
        id: item.value,
        label: item.label,
        content: item.value === tab ? panels[item.value] : null,
      }))}
    />
  )
}
