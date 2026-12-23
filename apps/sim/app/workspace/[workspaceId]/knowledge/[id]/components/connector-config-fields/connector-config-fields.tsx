'use client'

import { Button, ChipDropdown, ChipInput, ChipModalField, ChipTextarea, Tooltip } from '@sim/emcn'
import { ArrowLeftRight, CircleInfo } from '@sim/emcn/icons'
import type { ConnectorAccessMode } from '@/lib/api/contracts/knowledge/connectors'
import type { ResourceScope } from '@/lib/core/resource-scope'
import type {
  SourceSelectionLabel,
  SourceSelectionLabels,
} from '@/lib/knowledge/connectors/source-identity'
import type { Credential } from '@/lib/oauth/types'
import type { SelectorKey } from '@/lib/selectors/manifest'
import { isConnectorFieldRequired } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-access-field/connector-access'
import { ConnectorSelectorField } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-selector-field'
import type {
  ConfigFieldMap,
  ConfigFieldValue,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/hooks/use-connector-config-fields'
import type { ConnectorConfigField, ConnectorMeta } from '@/connectors/types'

export interface ConnectorConfigFieldsProps {
  scope?: ResourceScope
  accessMode?: ConnectorAccessMode
  /** Registry definition whose `configFields` drive the rendered rows. */
  connectorConfig: ConnectorMeta
  /** Current values keyed by field ID. */
  sourceConfig: ConfigFieldMap
  selectionLabels?: SourceSelectionLabels
  /** OAuth credential backing selector fields, when available. */
  credentialId: string | null
  credentialType?: Credential['type']
  /** Canonical-pair groups keyed by `canonicalParamId`. */
  canonicalGroups: Map<string, ConnectorConfigField[]>
  /** Active mode per canonical pair. */
  canonicalModes: Record<string, 'basic' | 'advanced'>
  /** Visibility predicate honoring `condition` / canonical mode. */
  isFieldVisible: (field: ConnectorConfigField) => boolean
  /** Field value change handler. */
  onFieldChange: (
    fieldId: string,
    value: ConfigFieldValue,
    selectedOptions?: SourceSelectionLabel[]
  ) => void
  /** Swaps a canonical pair between selector and manual input. */
  onToggleCanonicalMode: (canonicalId: string) => void
  /** Disables configuration fields during submission. */
  disabled: boolean
  /** A text field that takes one value per line, such as several sources created at once. */
  multiLineFieldId?: string
}

/**
 * Renders the connector's dynamic configuration fields as canonical
 * `ChipModalField` rows. Shared by the add- and edit-connector modals so the
 * label + info tooltip + canonical-pair toggle + selector/dropdown/input
 * switch stays identical in both flows.
 */
export function ConnectorConfigFields({
  scope,
  accessMode = 'workspace',
  connectorConfig,
  sourceConfig,
  selectionLabels,
  credentialId,
  credentialType,
  canonicalGroups,
  canonicalModes,
  isFieldVisible,
  onFieldChange,
  onToggleCanonicalMode,
  disabled,
  multiLineFieldId,
}: ConnectorConfigFieldsProps) {
  return (
    <>
      {connectorConfig.configFields.map((field) => {
        if (!isFieldVisible(field)) return null

        const title = accessMode === 'admin' ? (field.titleInAdminMode ?? field.title) : field.title
        const description =
          accessMode === 'admin'
            ? (field.descriptionInAdminMode ?? field.description)
            : field.description
        const canonicalId = field.canonicalParamId
        const hasCanonicalPair =
          canonicalId && (canonicalGroups.get(canonicalId)?.length ?? 0) === 2

        return (
          <ChipModalField
            key={field.id}
            type='custom'
            title={
              /**
               * Buttons inside the field's `Label` would become its labeled
               * control, so a click on the title text would forward to them.
               * Cancelling the click's default action keeps label clicks
               * inert without affecting the buttons' own handlers.
               */
              <span
                className='flex w-full items-center justify-between'
                onClick={(event) => event.preventDefault()}
              >
                <span className='flex items-center gap-1'>
                  <span>
                    {title}
                    {isConnectorFieldRequired(field, connectorConfig, accessMode) && (
                      <span className='ml-0.5'>*</span>
                    )}
                  </span>
                  {description && (
                    <Tooltip.Root>
                      <Tooltip.Trigger asChild>
                        <Button
                          type='button'
                          variant='ghost'
                          size='icon-sm'
                          aria-label={`About ${title}`}
                        >
                          <CircleInfo className='size-3.5' />
                        </Button>
                      </Tooltip.Trigger>
                      <Tooltip.Content side='top'>{description}</Tooltip.Content>
                    </Tooltip.Root>
                  )}
                </span>
                {hasCanonicalPair && canonicalId && (
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <Button
                        type='button'
                        variant='quiet'
                        size='icon-sm'
                        disabled={disabled}
                        aria-label={`Switch ${title} to ${field.mode === 'basic' ? 'manual input' : 'selector'}`}
                        onClick={() => onToggleCanonicalMode(canonicalId)}
                      >
                        <ArrowLeftRight className='size-3.5' />
                      </Button>
                    </Tooltip.Trigger>
                    <Tooltip.Content side='top'>
                      {field.mode === 'basic' ? 'Switch to manual input' : 'Switch to selector'}
                    </Tooltip.Content>
                  </Tooltip.Root>
                )}
              </span>
            }
          >
            {field.type === 'selector' && field.selectorKey ? (
              <ConnectorSelectorField
                scope={scope}
                field={field as ConnectorConfigField & { selectorKey: SelectorKey }}
                value={sourceConfig[field.id] ?? (field.multi ? [] : '')}
                onChange={(value, selectedOptions) =>
                  onFieldChange(field.id, value, selectedOptions)
                }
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
            ) : field.type === 'dropdown' && field.options ? (
              <ChipDropdown
                disabled={disabled}
                options={field.options.map((opt) => ({
                  label: opt.label,
                  value: opt.id,
                }))}
                value={
                  typeof sourceConfig[field.id] === 'string'
                    ? (sourceConfig[field.id] as string) || undefined
                    : undefined
                }
                onChange={(value) => onFieldChange(field.id, value)}
                placeholder={field.placeholder || `Select ${title.toLowerCase()}`}
                align='start'
                fullWidth
              />
            ) : field.id === multiLineFieldId ? (
              <ChipTextarea
                disabled={disabled}
                rows={4}
                value={sourceConfig[field.id]?.toString() ?? ''}
                onChange={(e) => onFieldChange(field.id, e.target.value)}
                placeholder={
                  field.placeholder ? `${field.placeholder}, one per line` : 'One per line'
                }
              />
            ) : (
              <ChipInput
                disabled={disabled}
                value={
                  Array.isArray(sourceConfig[field.id])
                    ? (sourceConfig[field.id] as string[]).join(', ')
                    : (sourceConfig[field.id] as string) || ''
                }
                onChange={(e) => onFieldChange(field.id, e.target.value)}
                placeholder={field.placeholder}
              />
            )}
          </ChipModalField>
        )
      })}
    </>
  )
}
