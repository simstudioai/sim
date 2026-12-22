'use client'

import { lazy, Suspense } from 'react'
import { SelectField, TextField } from '@sim/emcn/field'
import {
  type ConfigFieldMap,
  type ConfigFieldValue,
  type ConnectorAccessMode,
  type ConnectorConfigField,
  type ConnectorMeta,
  isConnectorFieldRequired,
  type ResourceScope,
  type SourceSelectionLabel,
} from '@/app/(product)/_lib/data/knowledge/connectors'
import { sentenceCase } from '@/app/(product)/_lib/shared/sentence-case'

interface ConnectorFieldsProps {
  /** The workspace or organization whose account the selector fields browse with. */
  scope: ResourceScope
  accessMode: ConnectorAccessMode
  connectorConfig: ConnectorMeta
  sourceConfig: ConfigFieldMap
  selectionLabels?: Record<string, SourceSelectionLabel[] | undefined>
  /** The account selector fields browse with. */
  credentialId: string | null
  credentialType?: string
  canonicalGroups: Map<string, ConnectorConfigField[]>
  canonicalModes: Record<string, 'basic' | 'advanced'>
  isFieldVisible: (field: ConnectorConfigField) => boolean
  onFieldChange: (
    fieldId: string,
    value: ConfigFieldValue,
    selectedOptions?: SourceSelectionLabel[]
  ) => void
  disabled: boolean
}

/**
 * Provider selectors reach the selector registry, which carries every block's definition, so they
 * load only when a source with a selector field is being configured.
 */
const ConnectorSelectorField = lazy(() =>
  import('@/app/(product)/_components/connector-selector-field/connector-selector-field').then(
    (module) => ({ default: module.ConnectorSelectorField })
  )
)

/**
 * A connector's configuration, one field per row as its registry entry declares it: a provider
 * selector, a fixed choice, or text. An entry the registry declares twice, as a selector and as
 * text, is one selector that also takes what is typed; administrator access can rename or require
 * a field.
 */
export function ConnectorFields(props: ConnectorFieldsProps) {
  return props.connectorConfig.configFields.map((field) =>
    props.isFieldVisible(field) ? (
      <ConnectorField key={field.canonicalParamId ?? field.id} field={field} fields={props} />
    ) : null
  )
}

/** What a field needs said that its label and placeholder cannot hold (`helper-copy`). */
function fieldHint(
  field: ConnectorConfigField,
  accessMode: ConnectorAccessMode,
  required: boolean
) {
  if (accessMode === 'admin' && field.descriptionInAdminMode) return field.descriptionInAdminMode
  return required && field.type === 'short-input' ? field.description : undefined
}

/** An unset choice reads as the option its registry entry labels the default, where one is. */
function defaultOption({ options }: ConnectorConfigField) {
  return options?.find((option) => option.label.includes('(default'))?.id ?? null
}

function ConnectorField({
  field,
  fields: {
    scope,
    accessMode,
    connectorConfig,
    sourceConfig,
    selectionLabels,
    credentialId,
    credentialType,
    canonicalGroups,
    canonicalModes,
    onFieldChange,
    disabled,
  },
}: {
  /** The one its saved value belongs to, where the registry declares a selector and a text form. */
  field: ConnectorConfigField
  fields: ConnectorFieldsProps
}) {
  const forms = (field.canonicalParamId && canonicalGroups.get(field.canonicalParamId)) || [field]
  const shown = forms.find((form) => form.type === 'selector') ?? field
  const required = isConnectorFieldRequired(shown, connectorConfig, accessMode)
  const label = sentenceCase(
    (accessMode === 'admin' ? shown.titleInAdminMode : undefined) ?? shown.title
  )
  const hint = fieldHint(shown, accessMode, required)
  const raw = sourceConfig[field.id] ?? (field.multi ? [] : '')
  if (shown.type === 'selector' && shown.selectorKey)
    return (
      <Suspense fallback={null}>
        <ConnectorSelectorField
          scope={scope}
          field={{ ...shown, selectorKey: shown.selectorKey }}
          typedField={forms.find((form) => form !== shown)}
          label={label}
          optional={!required}
          hint={hint}
          value={raw}
          onChange={(value, selected) => onFieldChange(field.id, value, selected)}
          selectedLabels={selectionLabels?.[field.canonicalParamId ?? field.id]}
          credentialId={credentialId}
          serviceAccountSubjectFieldId={
            credentialType === 'service_account' && connectorConfig.auth.mode === 'oauth'
              ? connectorConfig.auth.serviceAccountSubjectFieldId
              : undefined
          }
          sourceConfig={sourceConfig}
          configFields={connectorConfig.configFields}
          canonicalModes={canonicalModes}
          disabled={disabled}
        />
      </Suspense>
    )
  if (field.type === 'dropdown' && field.options)
    return (
      <SelectField
        label={label}
        optional={!required}
        hint={hint}
        disabled={disabled}
        placeholder={field.placeholder ?? `Select ${label.toLowerCase()}`}
        value={typeof raw === 'string' && raw ? raw : defaultOption(field)}
        onValueChange={(value) => onFieldChange(field.id, value)}
        options={field.options.map((option) => ({ value: option.id, label: option.label }))}
      />
    )
  return (
    <TextField
      label={label}
      optional={!required}
      hint={hint}
      disabled={disabled}
      placeholder={field.placeholder ?? `Enter ${label.toLowerCase()}`}
      value={Array.isArray(raw) ? raw.join(', ') : raw}
      onChange={(value) => onFieldChange(field.id, value)}
      autoComplete='off'
    />
  )
}
