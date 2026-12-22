'use client'

import { Combobox } from '@sim/emcn/combobox'
import type { PickerServerSearch } from '@sim/emcn/picker/search-popup'
import {
  type SelectorKey,
  useConnectorSelector,
} from '@/app/(product)/_lib/data/knowledge/connector-selectors'
import type {
  ConfigFieldMap,
  ConfigFieldValue,
  ConnectorConfigField,
  ResourceScope,
  SourceSelectionLabel,
} from '@/app/(product)/_lib/data/knowledge/connectors'
import { sentenceCase } from '@/app/(product)/_lib/shared/sentence-case'

interface ConnectorSelectorFieldProps {
  scope: ResourceScope
  field: ConnectorConfigField & { selectorKey: SelectorKey }
  /** The registry's text form of the same setting: the picker then also takes what is typed. */
  typedField?: ConnectorConfigField
  label: string
  optional?: boolean
  hint?: string
  value: ConfigFieldValue
  onChange: (value: ConfigFieldValue, selectedOptions?: SourceSelectionLabel[]) => void
  credentialId: string | null
  serviceAccountSubjectFieldId?: string
  sourceConfig: ConfigFieldMap
  configFields: ConnectorConfigField[]
  canonicalModes: Record<string, 'basic' | 'advanced'>
  selectedLabels?: SourceSelectionLabel[]
  disabled?: boolean
}

/** A label inside a sentence, its leading acronym kept (GID, URL). */
function lowerFirst(label: string) {
  return /^[A-Z]{2}/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1)
}

/** Ids typed or pasted as one comma-separated line. */
function splitIds(text: string) {
  return text.split(',').flatMap((part) => part.trim() || [])
}

/**
 * Chooses a connector's source items from the provider, through the selected account: one item or
 * several, searched on the provider, paged as the list scrolls, and all of them at once where the
 * source allows. A setting that also takes an id or a name offers what is typed in the same list,
 * so it opens with no account and when the list cannot load; one that does not waits on its account
 * and on any field it depends on.
 */
export function ConnectorSelectorField({
  scope,
  field,
  typedField,
  label,
  optional,
  hint,
  value,
  onChange,
  credentialId,
  serviceAccountSubjectFieldId,
  sourceConfig,
  configFields,
  canonicalModes,
  selectedLabels,
  disabled,
}: ConnectorSelectorFieldProps) {
  const selector = useConnectorSelector({
    scope,
    field,
    value,
    onChange,
    credentialId,
    serviceAccountSubjectFieldId,
    sourceConfig,
    configFields,
    canonicalModes,
    selectedLabels,
    disabled,
  })
  const waiting = !credentialId || !selector.depsResolved
  const waitingMessage = credentialId
    ? `Set ${selector.dependencyTitle ? sentenceCase(selector.dependencyTitle) : 'the fields above'} first`
    : 'Connect an account first'
  const query = selector.searchTerm.trim()
  const matches = (text: string) => text.toLowerCase().includes(query.toLowerCase())
  const values = Array.isArray(value) ? value : value ? [value] : []
  const labels = new Map(
    [
      ...(typedField?.options ?? []).map((option) => ({ value: option.id, label: option.label })),
      ...selector.comboboxOptions,
    ].map((option) => [option.value, option.label])
  )
  /** Chosen values the list never named, such as typed ids, kept as rows so they can be cleared. */
  const typedValues =
    typedField && !selector.isLoading && !selector.isLoadingSelectedOptions
      ? values.filter((id) => !labels.has(id) && id !== field.selectAllValue && matches(id))
      : []
  /** What the provider itself matched, which may be on text the option does not show. */
  const found = new Set(selector.supportsSearch ? selector.options.map((option) => option.id) : [])
  const listed = selector.comboboxOptions.filter((option) =>
    query
      ? found.has(option.value) || matches(option.label) || matches(option.value)
      : !option.hidden
  )
  /** The registry's own choices, such as All Mail, less those the provider lists by the same name. */
  const provided = new Set(selector.options.map((option) => option.label.toLowerCase()))
  const fixed = (typedField?.options ?? []).filter(
    (option) =>
      matches(option.label) &&
      (values.includes(option.id) || !provided.has(option.label.toLowerCase()))
  )
  const options = [
    ...typedValues.map((id) => ({ value: id, label: id })),
    ...listed.map((option) => ({ value: option.value, label: option.label })),
    ...fixed.map((option, index) => ({
      value: option.id,
      label: option.label,
      separatorBefore: index === 0 && listed.length > 0,
    })),
  ]
  const canSelectAll =
    selector.isMulti &&
    field.allowSelectAll &&
    (selector.options.length > 0 || selector.hasMore || selector.allSelected)
  const typed = Boolean(typedField && !typedField.options)
  const search: PickerServerSearch = {
    query: selector.searchTerm,
    onQueryChange: (next, details) => {
      if (details.reason !== 'item-press') selector.handleSearchChange(next)
    },
    hasMore: selector.hasMore,
    loading: selector.isLoading || selector.isFetchingMore || selector.isLoadingAll,
    error: selector.error ? 'Could not load options' : undefined,
    onLoadMore: () => void selector.loadMore(),
    onRetry: () => void selector.refetch(),
    emptyMessage: waiting ? waitingMessage : selector.emptyMessage,
    typed: typed && !selector.isLoading,
    command: canSelectAll
      ? {
          label: selector.isLoadingAll
            ? 'Selecting…'
            : selector.allSelected
              ? 'Clear selection'
              : 'Select all',
          icon: selector.allSelected ? 'I105' : 'select-all',
          disabled:
            !selector.isEnabled ||
            selector.hasSearch ||
            selector.isFetching ||
            selector.isLoadingAll,
          onSelect: () => void selector.selectAll(),
        }
      : undefined,
  }
  const searchLabel =
    typedField && typed
      ? `Search or enter ${lowerFirst(sentenceCase(typedField.title))}`
      : `Search ${label.toLowerCase()}`
  const placeholder =
    waiting && !typedField
      ? waitingMessage
      : (field.placeholder ?? `Select ${field.title.toLowerCase()}`)
  const locked = disabled || (waiting && !typedField)

  if (selector.isMulti)
    return (
      <Combobox
        multiple
        label={label}
        optional={optional}
        hint={hint}
        options={options}
        search={search}
        searchLabel={searchLabel}
        placeholder={placeholder}
        disabled={locked}
        value={values}
        selectedLabels={Object.fromEntries(labels)}
        onValueChange={(next) => {
          const entered = next.find((id) => !values.includes(id) && !labels.has(id))
          if (entered === undefined) return selector.handleChange(next)
          selector.handleSearchChange('')
          selector.handleChange([
            ...new Set(next.flatMap((id) => (id === entered ? splitIds(id) : id))),
          ])
        }}
        error={selector.bulkError ?? undefined}
      />
    )

  return (
    <Combobox
      label={label}
      optional={optional}
      hint={hint}
      options={options}
      search={search}
      searchLabel={searchLabel}
      placeholder={placeholder}
      disabled={locked}
      value={selector.singleValue || null}
      selectedLabel={
        selector.singleValue
          ? (labels.get(selector.singleValue) ?? selector.singleValue)
          : undefined
      }
      onValueChange={(next) => {
        if (next && !labels.has(next)) selector.handleSearchChange('')
        selector.handleChange(next ?? '')
      }}
    />
  )
}
