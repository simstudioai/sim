'use client'

import { Combobox } from '@sim/emcn/combobox'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { getErrorMessage } from '@sim/utils/errors'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { FieldStack, SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import {
  agentDefaultModelIds,
  type EditorModel,
  isAgentDefaultUsable,
  matchesStatusFilter,
  type PermissionGroupConfig,
  type PermissionStatusFilter,
  PLATFORM_DEFAULT_MODEL,
  SIM_AUTO_MODEL_ID,
  useProviderModelLists,
} from '@/app/(product)/_lib/data/access-control'
import {
  ModelVendorRow,
  PermissionBulkSelect,
  type PermissionControls,
  ProviderRow,
  StatusFilter,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/access-control/permission-rows'

interface AgentDefaultProps {
  config: PermissionGroupConfig
  model: EditorModel
  hosted: boolean
  onChange: (value: string | null) => void
}

/** An allowed default for new Agent blocks governed by this group. */
function AgentDefault({ config, model, hosted, onChange }: AgentDefaultProps) {
  const dynamicModels = useProviderModelLists(
    model.dynamicProviderIds.filter((provider) =>
      model.providerIds.includes(provider)
    ) as Parameters<typeof useProviderModelLists>[0],
    undefined
  )
  const { autoAllowed, models } = agentDefaultModelIds({
    config,
    providerIds: model.providerIds,
    staticModels: model.providerModels,
    dynamicModels,
    hosted,
    facts: model.facts,
  })
  const saved = config.defaultAgentModel
  const options = [
    { label: 'Platform default', value: PLATFORM_DEFAULT_MODEL },
    ...(autoAllowed ? [{ label: 'Auto', value: SIM_AUTO_MODEL_ID }] : []),
    ...models.map((id) => ({ label: id, value: id })),
  ]
  const usable = isAgentDefaultUsable(
    config,
    { hosted, providerIds: model.providerIds },
    model.facts
  )
  return (
    <Combobox
      label='Agent default'
      searchLabel='Select a model'
      placeholder='Select a model'
      options={options}
      value={saved ?? PLATFORM_DEFAULT_MODEL}
      selectedLabel={saved === SIM_AUTO_MODEL_ID ? 'Auto' : (saved ?? 'Platform default')}
      error={usable ? undefined : 'Agent default must be an available, allowed model'}
      onValueChange={(next) => {
        if (next) onChange(next === PLATFORM_DEFAULT_MODEL ? null : next)
      }}
    />
  )
}

interface ProvidersTabProps {
  model: EditorModel
  controls: PermissionControls
  config: PermissionGroupConfig
  hosted: boolean
  providers: { isLoading: boolean; error: unknown; retrying: boolean; retry: () => void }
  search: string
  query: string
  status: PermissionStatusFilter
  onSearchChange: (search: string) => void
  onStatusChange: (status: PermissionStatusFilter) => void
  onAgentDefaultChange: (model: string | null) => void
}

/** The group's model providers and the default model new Agent blocks start on. */
export function ProvidersTab({
  model,
  controls,
  config,
  hosted,
  providers,
  search,
  query,
  status,
  onSearchChange,
  onStatusChange,
  onAgentDefaultChange,
}: ProvidersTabProps) {
  if (providers.isLoading) return null
  if (providers.error) {
    return (
      <FailureNotice
        message={getErrorMessage(providers.error, 'Failed to load provider availability')}
        retrying={providers.retrying}
        onRetry={providers.retry}
      />
    )
  }
  const shown = (id: string, name: string) =>
    (!query || `${name} ${id}`.toLowerCase().includes(query)) &&
    matchesStatusFilter(status, controls.getState({ kind: 'provider', id }))
  const filtered = model.providerIds.filter((id) => shown(id, model.providerName(id)))
  const vendors = model.modelVendors.filter(({ id, name }) => shown(id, name))
  return (
    <SectionStack>
      <SettingsSection title='Agent default'>
        <FieldStack>
          <AgentDefault
            config={config}
            model={model}
            hosted={hosted}
            onChange={onAgentDefaultChange}
          />
        </FieldStack>
      </SettingsSection>
      <ControlBar
        search={
          <SearchField
            variant='quiet'
            label='Search providers'
            placeholder='Search providers…'
            value={search}
            onValueChange={onSearchChange}
          />
        }
      >
        <StatusFilter value={status} onChange={onStatusChange} />
        <PermissionBulkSelect
          targets={[...filtered, ...vendors.map(({ id }) => id)].map((id) => ({
            kind: 'provider',
            id,
          }))}
          controls={controls}
        />
      </ControlBar>
      {filtered.length === 0 && vendors.length === 0 ? (
        <SettingsList title='Providers' empty='No matching providers' />
      ) : (
        <SettingsSection title='Providers'>
          {filtered.map((providerId) => (
            <ProviderRow
              key={providerId}
              providerId={providerId}
              model={model}
              controls={controls}
            />
          ))}
          {vendors.map((vendor) => (
            <ModelVendorRow key={vendor.id} vendor={vendor} controls={controls} />
          ))}
        </SettingsSection>
      )}
    </SectionStack>
  )
}
