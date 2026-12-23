'use client'

import { useState } from 'react'
import { ChipDropdown, ChipInput, toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { CreateDataDrainBody } from '@/lib/api/contracts/data-drains'
import {
  SettingsField,
  SettingsRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { DESTINATION_FORM_REGISTRY } from '@/ee/data-drains/destinations/registry'
import { useCreateDataDrain } from '@/ee/data-drains/hooks/data-drains'
import { CADENCE_OPTIONS, DESTINATION_OPTIONS, SOURCE_OPTIONS } from '@/ee/data-drains/labels'
import type { CADENCE_TYPES, SOURCE_TYPES } from '@/ee/data-drains/lib/types'
import { DESTINATION_TYPES } from '@/ee/data-drains/lib/types'

const logger = createLogger('DataDrainCreate')

interface DataDrainCreateProps {
  organizationId: string
  onBack: () => void
  /** Lands the caller on the drain it just created, matching the skills create flow. */
  onCreated: (drainId: string) => void
}

/**
 * Full-page data drain creation rendered as a settings detail sub-view: a back
 * chip, Discard and Create, and the common fields plus the selected destination's
 * own fields from {@link DESTINATION_FORM_REGISTRY}.
 */
export function DataDrainCreate({ organizationId, onBack, onCreated }: DataDrainCreateProps) {
  const createDrain = useCreateDataDrain()

  const [name, setName] = useState('')
  const [source, setSource] = useState<(typeof SOURCE_TYPES)[number]>('workflow_logs')
  const [cadence, setCadence] = useState<(typeof CADENCE_TYPES)[number]>('daily')
  const [destinationType, setDestinationType] = useState<(typeof DESTINATION_TYPES)[number]>(
    DESTINATION_TYPES[0]
  )
  const [destState, setDestState] = useState<unknown>(
    () => DESTINATION_FORM_REGISTRY[DESTINATION_TYPES[0]].initialState
  )

  const spec = DESTINATION_FORM_REGISTRY[destinationType]
  const canSubmit = name.trim().length > 0 && spec.isComplete(destState)

  const isDirty =
    name.trim().length > 0 ||
    JSON.stringify(destState) !== JSON.stringify(spec.initialState) ||
    source !== 'workflow_logs' ||
    cadence !== 'daily' ||
    destinationType !== DESTINATION_TYPES[0]

  const resetDraft = () => {
    setName('')
    setSource('workflow_logs')
    setCadence('daily')
    setDestinationType(DESTINATION_TYPES[0])
    setDestState(DESTINATION_FORM_REGISTRY[DESTINATION_TYPES[0]].initialState)
  }
  const guard = useSettingsUnsavedGuard({
    isDirty,
    navigationBlocked: createDrain.isPending,
    onDiscard: resetDraft,
  })

  const handleDestinationChange = (next: (typeof DESTINATION_TYPES)[number]) => {
    if (createDrain.isPending) return
    setDestinationType(next)
    setDestState(DESTINATION_FORM_REGISTRY[next].initialState)
  }

  const handleSubmit = async () => {
    if (!canSubmit || createDrain.isPending) return
    const body = {
      name: name.trim(),
      source,
      scheduleCadence: cadence,
      ...spec.toDestinationBranch(destState),
    } as CreateDataDrainBody
    try {
      const drain = await createDrain.mutateAsync({ organizationId, body })
      toast.success('Drain created')
      onCreated(drain.id)
    } catch (error) {
      toast.error("Couldn't create drain", {
        description: getUserFacingErrorMessage(error, ''),
      })
      logger.error('Failed to create data drain', { error })
    }
  }

  const actions = saveDiscardActions({
    creating: true,
    dirty: isDirty,
    saving: createDrain.isPending,
    onSave: () => void handleSubmit(),
    onDiscard: resetDraft,
    saveDisabled: !canSubmit,
    saveTooltip: canSubmit ? undefined : 'Name the drain and complete its destination',
  })

  return (
    <>
      <SettingsPanel
        back={{ onSelect: () => guard.guardBack(onBack) }}
        title='New drain'
        actions={actions}
      >
        <fieldset disabled={createDrain.isPending} className='min-w-0'>
          <div className='flex flex-col gap-6'>
            <SettingsSection label='Drain'>
              <SettingsField label='Name' htmlFor='data-drain-name'>
                <ChipInput
                  id='data-drain-name'
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </SettingsField>
              <SettingsRow label='Source'>
                <div className='w-45'>
                  <ChipDropdown
                    disabled={createDrain.isPending}
                    aria-label='Source'
                    value={source}
                    onChange={(v) => setSource(v as (typeof SOURCE_TYPES)[number])}
                    options={SOURCE_OPTIONS}
                    align='start'
                    fullWidth
                    matchTriggerWidth={false}
                  />
                </div>
              </SettingsRow>
              <SettingsRow label='Cadence'>
                <div className='w-45'>
                  <ChipDropdown
                    disabled={createDrain.isPending}
                    aria-label='Cadence'
                    value={cadence}
                    onChange={(v) => setCadence(v as (typeof CADENCE_TYPES)[number])}
                    options={CADENCE_OPTIONS}
                    align='start'
                    fullWidth
                    matchTriggerWidth={false}
                  />
                </div>
              </SettingsRow>
            </SettingsSection>

            <SettingsSection label='Destination'>
              <SettingsRow label='Type'>
                <div className='w-45'>
                  <ChipDropdown
                    disabled={createDrain.isPending}
                    aria-label='Destination type'
                    value={destinationType}
                    onChange={(v) =>
                      handleDestinationChange(v as (typeof DESTINATION_TYPES)[number])
                    }
                    options={DESTINATION_OPTIONS}
                    align='start'
                    fullWidth
                    matchTriggerWidth={false}
                  />
                </div>
              </SettingsRow>
              <spec.FormFields
                state={destState}
                setState={(state) => {
                  if (!createDrain.isPending) setDestState(state)
                }}
              />
            </SettingsSection>
          </div>
        </fieldset>
      </SettingsPanel>
    </>
  )
}
