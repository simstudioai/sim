'use client'

import { memo, useCallback, useEffect, useMemo, useRef } from 'react'
import { Chip, Combobox, type ComboboxOption, Label } from '@sim/emcn'
import { ChevronDown, ChevronUp, Plus, Trash } from '@sim/emcn/icons'
import { generateShortId } from '@sim/utils/id'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { writePendingCredentialCreateRequest } from '@/lib/credentials/client-state'
import {
  addFallbackRow,
  changeFallbackRowApiKey,
  changeFallbackRowModel,
  changeFallbackRowTuning,
  FALLBACK_TUNING_LABELS,
  type FallbackModelEntry,
  fallbackRowNeedsApiKey,
  type FallbackTuningKnob,
  getFallbackTuningKnobsToShow,
  getTuningOptionsForModel,
  isViableFallbackModel,
  isWholeEnvVarReference,
  MAX_FALLBACK_MODELS,
  moveFallbackRow,
  ordinalChoiceLabel,
  removeFallbackRow,
} from '@/lib/workflows/blocks/fallback-models'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { CardRowActions } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/card-row-actions'
import { useCardRowEditing } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-card-row-editing'
import { useSubBlockValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-value'
import { getModelOptions } from '@/blocks/utils'
import { usePersonalEnvironment, useWorkspaceEnvironment } from '@/hooks/queries/environment'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'
import { clusterOpenModelHosts } from '@/providers/open-models'
import { useProvidersStore } from '@/stores/providers/store'

const CREATE_SECRET_VALUE = 'action-create-secret'

/** The sibling values a preview renders against, since the store holds the live block's. */
interface FallbackListPreviewPrimary {
  model?: unknown
  reasoningEffort?: unknown
  thinkingLevel?: unknown
  verbosity?: unknown
}

interface ModelFallbackListProps {
  blockId: string
  subBlockId: string
  isPreview?: boolean
  previewValue?: FallbackModelEntry[] | null
  /** Required for a faithful preview; ignored outside preview mode. */
  previewPrimary?: FallbackListPreviewPrimary
  disabled?: boolean
}

/** A viable model before the per-row `disabled` flag is stamped on it. */
interface ViableModelOption {
  label: string
  value: string
  icon?: React.ComponentType<{ className?: string }>
  detail?: string
  searchTerms?: readonly string[]
}

interface FallbackRowProps {
  row: FallbackModelEntry
  index: number
  /** The row can move down only while another follows it. */
  isLast: boolean
  /** Move controls render only once a second row exists. */
  canMove: boolean
  primaryModel: string
  primaryTuning: Partial<Record<FallbackTuningKnob, unknown>>
  viableOptions: ViableModelOption[]
  /** Models any row holds; a row's own model is exempted when its options are built. */
  takenModels: ReadonlySet<string>
  envVarOptions: ComboboxOption[]
  readOnly: boolean
  /** Hidden for a viewer and in a preview; otherwise the reason the controls are disabled. */
  actionsHidden: boolean
  actionsBlockedReason: string | undefined
  onChangeModel: (id: string, model: string) => void
  onChangeApiKey: (id: string, apiKey: string) => void
  onChangeTuning: (id: string, knob: FallbackTuningKnob, value: string) => void
  onMove: (id: string, direction: -1 | 1) => void
  onRemove: (id: string) => void
}

const FallbackRow = memo(function FallbackRow({
  row,
  index,
  isLast,
  canMove,
  primaryModel,
  primaryTuning,
  viableOptions,
  takenModels,
  envVarOptions,
  readOnly,
  actionsHidden,
  actionsBlockedReason,
  onChangeModel,
  onChangeApiKey,
  onChangeTuning,
  onMove,
  onRemove,
}: FallbackRowProps) {
  /** Credential visibility follows the server-resolved shape, including late hydration. */
  useDeploymentShape()
  const modelOptions = useMemo(
    (): ComboboxOption[] =>
      viableOptions.map((option) => ({
        ...option,
        disabled: option.value !== row.model && takenModels.has(option.value),
      })),
    [viableOptions, takenModels, row.model]
  )

  const needsApiKey = fallbackRowNeedsApiKey(row.model, primaryModel)
  const tuningFields = getFallbackTuningKnobsToShow(row.model, primaryModel, primaryTuning).map(
    (knob) => ({
      knob,
      options: (getTuningOptionsForModel(row.model, knob) ?? []).map((value) => ({
        label: value,
        value,
      })),
    })
  )

  /** Only a reference is ever shown; anything else that reached the store reads as unset. */
  const apiKeyValue = isWholeEnvVarReference(row.apiKey) ? row.apiKey : ''

  return (
    <div data-fallback-row-id={row.id} className='min-w-0 rounded-sm border border-[var(--border)]'>
      <div className='flex items-center justify-between gap-2 rounded-t-sm bg-[var(--surface-4)] px-2.5 py-1.25'>
        <span className='text-sm text-[var(--text-muted)]'>{ordinalChoiceLabel(index)}</span>
        {!actionsHidden && (
          <div className='flex shrink-0 items-center gap-2'>
            <CardRowActions
              blockedReason={actionsBlockedReason}
              actions={[
                ...(canMove
                  ? [
                      {
                        label: 'Move up',
                        icon: ChevronUp,
                        onClick: () => onMove(row.id, -1),
                        disabled: index === 0,
                        disabledReason: 'Already first',
                      },
                      {
                        label: 'Move down',
                        icon: ChevronDown,
                        onClick: () => onMove(row.id, 1),
                        disabled: isLast,
                        disabledReason: 'Already last',
                      },
                    ]
                  : []),
                {
                  label: 'Delete fallback model',
                  icon: Trash,
                  onClick: () => onRemove(row.id),
                  destructive: true,
                },
              ]}
            />
          </div>
        )}
      </div>

      <div className='flex flex-col gap-2.5 rounded-b-sm border-t border-[var(--border)] bg-[var(--surface-2)] p-2'>
        <Combobox
          options={modelOptions}
          value={row.model}
          onChange={(model) => onChangeModel(row.id, model)}
          placeholder='Select model'
          aria-label={`${ordinalChoiceLabel(index)} model`}
          disabled={readOnly}
          searchable
          searchPlaceholder='Search models…'
          maxHeight={240}
          emptyMessage='No models available'
        />
        {needsApiKey && (
          <div className='flex flex-col gap-2'>
            <Label className='pl-0.5'>API key</Label>
            <Combobox
              options={envVarOptions}
              value={apiKeyValue}
              onChange={(apiKey) => onChangeApiKey(row.id, apiKey)}
              placeholder='Select secret'
              aria-label={`${ordinalChoiceLabel(index)} API key`}
              disabled={readOnly}
              searchable
              searchPlaceholder='Search secrets…'
              maxHeight={240}
              emptyMessage='No secrets'
            />
          </div>
        )}
        {tuningFields.map(({ knob, options }) => (
          <div key={knob} className='flex flex-col gap-2'>
            <Label className='pl-0.5'>{FALLBACK_TUNING_LABELS[knob]}</Label>
            <Combobox
              options={options}
              value={row[knob] ?? options[0]?.value ?? ''}
              onChange={(value) => onChangeTuning(row.id, knob, value)}
              placeholder={`Select ${FALLBACK_TUNING_LABELS[knob].toLowerCase()}`}
              aria-label={`${ordinalChoiceLabel(index)} ${FALLBACK_TUNING_LABELS[knob].toLowerCase()}`}
              disabled={readOnly}
              className='w-full'
            />
          </div>
        ))}
      </div>
    </div>
  )
})

/**
 * Ordered fallback models for a model-driven block: the 2nd, 3rd, ... choice
 * tried in sequence when the request to the block's own model fails.
 *
 * Every write is the whole array, so a collaborator's concurrent edit and an
 * undo both flow straight through the store. A row's key is stored only as a
 * `{{ENV_VAR}}` reference: the picker offers the workspace's secret names and
 * nothing else, which is what keeps a raw secret out of the list value (see
 * `FallbackModelEntry`). The row transforms live in `fallback-models.ts`.
 */
export function ModelFallbackList({
  blockId,
  subBlockId,
  isPreview = false,
  previewValue,
  previewPrimary,
  disabled = false,
}: ModelFallbackListProps) {
  const { workspaceId } = useWorkflowScope()
  const { navigateToSettings } = useSettingsNavigation()
  const { isModelUsable } = usePermissionConfig()
  const deploymentShape = useDeploymentShape()
  const providers = useProvidersStore((state) => state.providers)
  const [storeValue, setStoreValue] = useSubBlockValue<FallbackModelEntry[]>(blockId, subBlockId)
  const [primaryModelValue] = useSubBlockValue<string>(blockId, 'model')
  const [primaryReasoningEffort] = useSubBlockValue<string>(blockId, 'reasoningEffort')
  const [primaryThinkingLevel] = useSubBlockValue<string>(blockId, 'thinkingLevel')
  const [primaryVerbosity] = useSubBlockValue<string>(blockId, 'verbosity')
  const { data: personalEnv = {} } = usePersonalEnvironment()
  const { data: workspaceEnv } = useWorkspaceEnvironment(workspaceId, {
    enabled: Boolean(workspaceId),
  })

  const readOnly = isPreview || disabled
  const rowEditing = useCardRowEditing(isPreview, readOnly)
  /** A preview shows another version's rows, so its gates read that version's primary, not the live one. */
  const primarySource = isPreview
    ? {
        model: previewPrimary?.model,
        reasoningEffort: previewPrimary?.reasoningEffort,
        thinkingLevel: previewPrimary?.thinkingLevel,
        verbosity: previewPrimary?.verbosity,
      }
    : {
        model: primaryModelValue,
        reasoningEffort: primaryReasoningEffort,
        thinkingLevel: primaryThinkingLevel,
        verbosity: primaryVerbosity,
      }
  const primaryModel = typeof primarySource.model === 'string' ? primarySource.model : ''
  const {
    reasoningEffort: sourceReasoningEffort,
    thinkingLevel: sourceThinkingLevel,
    verbosity: sourceVerbosity,
  } = primarySource
  const primaryTuning = useMemo(
    () => ({
      reasoningEffort: sourceReasoningEffort,
      thinkingLevel: sourceThinkingLevel,
      verbosity: sourceVerbosity,
    }),
    [sourceReasoningEffort, sourceThinkingLevel, sourceVerbosity]
  )
  const rows: FallbackModelEntry[] = useMemo(() => {
    const value = isPreview ? previewValue : storeValue
    return Array.isArray(value) ? value : []
  }, [isPreview, previewValue, storeValue])

  /**
   * `getModelOptions` reads the providers store itself; subscribing to
   * `providers` here is what recomputes the list when a dynamic provider's
   * models finish loading.
   */
  const viableOptions = useMemo(
    (): ViableModelOption[] =>
      clusterOpenModelHosts(
        getModelOptions().filter(
          (option) => isModelUsable(option.id) && isViableFallbackModel(option.id, primaryModel)
        )
      ).map((option) => ({
        label: option.displayLabel ?? option.label,
        value: option.id,
        ...(option.icon ? { icon: option.icon } : {}),
        ...(option.detail ? { detail: option.detail } : {}),
        ...(option.searchTerms ? { searchTerms: option.searchTerms } : {}),
      })),
    [primaryModel, isModelUsable, providers, deploymentShape]
  )

  const takenModels = useMemo(() => new Set(rows.map((row) => row.model).filter(Boolean)), [rows])

  const envVarOptions = useMemo((): ComboboxOption[] => {
    const names = workspaceId
      ? [
          ...Object.keys(workspaceEnv?.workspace ?? {}),
          ...Object.keys(workspaceEnv?.personal ?? {}),
        ]
      : Object.keys(personalEnv)
    const options: ComboboxOption[] = [...new Set(names)].map((name) => ({
      label: name,
      value: `{{${name}}}`,
    }))
    options.push({
      label: 'New secret',
      value: CREATE_SECRET_VALUE,
      icon: Plus,
      onSelect: () => {
        if (workspaceId) {
          writePendingCredentialCreateRequest({
            workspaceId,
            type: 'env_personal',
            requestedAt: Date.now(),
          })
        }
        navigateToSettings({ section: 'secrets' })
      },
    })
    return options
  }, [workspaceId, workspaceEnv, personalEnv, navigateToSettings])

  /**
   * Handlers read the latest rows through a ref so their identity survives an
   * edit; otherwise every keystroke in one row would re-render all of them.
   */
  const rowsRef = useRef(rows)
  useEffect(() => {
    rowsRef.current = rows
  }, [rows])

  const write = useCallback(
    (transform: (current: FallbackModelEntry[]) => FallbackModelEntry[]) => {
      if (readOnly) return
      const current = rowsRef.current
      const next = transform(current)
      if (next !== current) setStoreValue(next)
    },
    [readOnly, setStoreValue]
  )

  const handleAdd = useCallback(
    () => write((current) => addFallbackRow(current, generateShortId())),
    [write]
  )
  const handleRemove = useCallback(
    (id: string) => write((current) => removeFallbackRow(current, id)),
    [write]
  )
  const handleMove = useCallback(
    (id: string, direction: -1 | 1) => write((current) => moveFallbackRow(current, id, direction)),
    [write]
  )
  const handleChangeModel = useCallback(
    (id: string, model: string) =>
      write((current) => changeFallbackRowModel(current, id, model, primaryModel)),
    [primaryModel, write]
  )
  const handleChangeTuning = useCallback(
    (id: string, knob: FallbackTuningKnob, value: string) =>
      write((current) => changeFallbackRowTuning(current, id, knob, value)),
    [write]
  )
  const handleChangeApiKey = useCallback(
    (id: string, apiKey: string) => {
      if (apiKey === CREATE_SECRET_VALUE) return
      write((current) => changeFallbackRowApiKey(current, id, apiKey))
    },
    [write]
  )

  return (
    <div className='flex w-full min-w-0 flex-col gap-2.5'>
      {rows.map((row, index) => (
        <FallbackRow
          key={row.id}
          row={row}
          index={index}
          isLast={index === rows.length - 1}
          canMove={rows.length > 1}
          primaryModel={primaryModel}
          primaryTuning={primaryTuning}
          viableOptions={viableOptions}
          takenModels={takenModels}
          envVarOptions={envVarOptions}
          readOnly={readOnly}
          actionsHidden={rowEditing.hidden}
          actionsBlockedReason={rowEditing.blockedReason}
          onChangeModel={handleChangeModel}
          onChangeApiKey={handleChangeApiKey}
          onChangeTuning={handleChangeTuning}
          onMove={handleMove}
          onRemove={handleRemove}
        />
      ))}
      {!rowEditing.hidden && (
        <Chip
          leftIcon={Plus}
          className='self-start'
          onClick={handleAdd}
          disabled={Boolean(rowEditing.blockedReason) || rows.length >= MAX_FALLBACK_MODELS}
          disabledReason={rowEditing.blockedReason}
        >
          Add fallback model
        </Chip>
      )}
    </div>
  )
}
