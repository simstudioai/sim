'use client'

import { type ComponentType, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { Combobox } from '@sim/emcn/combobox'
import { Select } from '@sim/emcn/select'
import {
  FALLBACK_TUNING_LABELS,
  type FallbackModelEntry,
  type FallbackModelOption,
  type FallbackTuningKnob,
  isWholeEnvVarReference,
  ordinalChoiceLabel,
  type SecretReferenceOption,
} from '@/app/(product)/_lib/data/workflow-editor/builders'
import { RuleCard } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/filter-builder/rule-card'
import styles from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/model-fallback-list/model-fallback-list.module.css'

const EMPTY_FIELD = {}

/** A tuning knob the row must ask about, with the values its model accepts. */
export interface FallbackTuningField {
  knob: FallbackTuningKnob
  options: { value: string; label: string }[]
}

/** Props for {@link FallbackRow}. */
interface FallbackRowProps {
  row: FallbackModelEntry
  index: number
  /** The row can move down only while another follows it. */
  isLast: boolean
  /** Move actions show only once a second row exists. */
  canMove: boolean
  /** The block's own key field cannot serve this row's model, so it names a secret. */
  needsApiKey: boolean
  tuningFields: FallbackTuningField[]
  modelOptions: FallbackModelOption[]
  /** Models any row holds; the row's own model stays selectable. */
  takenModels: ReadonlySet<string>
  secretOptions: SecretReferenceOption[]
  readOnly: boolean
  onChangeModel: (id: string, model: string) => void
  onChangeApiKey: (id: string, apiKey: string) => void
  onChangeTuning: (id: string, knob: FallbackTuningKnob, value: string) => void
  onMove: (id: string, direction: -1 | 1) => void
  onRemove: (id: string) => void
  onCreateSecret: () => void
}

interface ModelMarkProps {
  icon: ComponentType<{ className?: string }>
}

/** A provider's mark beside a model's name, sized to the row's glyphs. */
function ModelMark({ icon: Mark }: ModelMarkProps) {
  return (
    <span className={styles.mark} aria-hidden='true'>
      <Mark />
    </span>
  )
}

/** Whether a model's label, id or search terms (its lab and host) contain the lowercased text. */
function modelMatches(option: FallbackModelOption, text: string): boolean {
  return [option.label, option.value, ...(option.searchTerms ?? [])].some((term) =>
    term.toLowerCase().includes(text)
  )
}

/**
 * One fallback model, tried in order after the block's own model fails: the model, the secret
 * holding its key when it runs on another provider, and any tuning its model needs that the
 * primary's settings cannot supply.
 */
export function FallbackRow({
  row,
  index,
  isLast,
  canMove,
  needsApiKey,
  tuningFields,
  modelOptions,
  takenModels,
  secretOptions,
  readOnly,
  onChangeModel,
  onChangeApiKey,
  onChangeTuning,
  onMove,
  onRemove,
  onCreateSecret,
}: FallbackRowProps) {
  const ordinal = ordinalChoiceLabel(index)
  const [modelQuery, setModelQuery] = useState('')
  const modelText = modelQuery.trim().toLowerCase()
  const selectedModel = modelOptions.find((option) => option.value === row.model)
  const matchingModels = modelText
    ? modelOptions.filter((option) => modelMatches(option, modelText))
    : modelOptions
  const options = matchingModels.map((option) => ({
    value: option.value,
    label: option.label,
    leading: option.icon ? <ModelMark icon={option.icon} /> : undefined,
    disabled: option.value !== row.model && takenModels.has(option.value),
    disabledReason: 'Already in the fallback list',
  }))
  // Only a whole reference is ever shown; anything else that reached the store reads as unset.
  const apiKey = isWholeEnvVarReference(row.apiKey) ? row.apiKey : ''
  const apiKeyOption = secretOptions.find((option) => option.value === apiKey)

  return (
    <RuleCard
      label={ordinal}
      title={ordinal}
      actions={
        readOnly ? undefined : (
          <>
            {canMove && (
              <>
                <Button
                  label='Move up'
                  iconLeft='I023'
                  size='sm'
                  disabled={index === 0}
                  onClick={() => onMove(row.id, -1)}
                />
                <Button
                  label='Move down'
                  iconLeft='I102'
                  size='sm'
                  disabled={isLast}
                  onClick={() => onMove(row.id, 1)}
                />
              </>
            )}
            <Button
              label='Remove fallback model'
              iconLeft='I105'
              size='sm'
              onClick={() => onRemove(row.id)}
            />
          </>
        )
      }
    >
      <Combobox
        label={`${ordinal} model`}
        labelHidden
        options={options}
        value={row.model || null}
        selectedLabel={row.model ? (selectedModel?.label ?? row.model) : undefined}
        selectedLeading={selectedModel?.icon ? <ModelMark icon={selectedModel.icon} /> : undefined}
        placeholder='Select a model'
        searchLabel='Search models'
        search={{
          query: modelQuery,
          onQueryChange: setModelQuery,
          emptyMessage: 'No matching models',
        }}
        onValueChange={(next) => {
          if (next !== null) onChangeModel(row.id, next)
        }}
        disabled={readOnly}
      />
      {needsApiKey && (
        <Combobox
          label='API key'
          options={secretOptions}
          value={apiKey || null}
          selectedLabel={apiKey ? (apiKeyOption?.label ?? apiKey) : undefined}
          placeholder='Select a secret'
          searchLabel='Search secrets'
          createLabel='Add secret'
          onCreate={onCreateSecret}
          onValueChange={(next) => {
            if (next !== null) onChangeApiKey(row.id, next)
          }}
          disabled={readOnly}
        />
      )}
      {tuningFields.map(({ knob, options: values }) => (
        <Select
          key={knob}
          label={FALLBACK_TUNING_LABELS[knob]}
          field={EMPTY_FIELD}
          options={values}
          value={row[knob] ?? values[0]?.value ?? ''}
          onValueChange={(next) => onChangeTuning(row.id, knob, next)}
          disabled={readOnly}
        />
      ))}
    </RuleCard>
  )
}
