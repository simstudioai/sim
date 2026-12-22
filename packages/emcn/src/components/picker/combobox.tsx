'use client'

import { MultiSelect, type MultiSelectProps } from '#emcn/components/picker/multi-select'
import {
  SearchableSelect,
  type SearchableSelectProps,
} from '#emcn/components/picker/searchable-select'

type SingleCombobox = Omit<SearchableSelectProps, 'presentation'> & {
  /** `text` uses the compact toolbar button with a popup wider than its label. */
  variant?: SearchableSelectProps['presentation']
  multiple?: never
  selectedLabels?: never
}

type MultipleCombobox = Omit<MultiSelectProps, 'presentation'> & {
  variant?: MultiSelectProps['presentation']
  /** Picks several values at once. */
  multiple: true
  defaultValue?: never
  selectedLabel?: never
  selectedLeading?: never
  createLabel?: never
  onCreate?: never
}

/** Base UI's Combobox: one value from searchable `options`, or several with `multiple`. */
export function Combobox({
  multiple,
  variant = 'field',
  label,
  labelHidden,
  optional,
  options,
  value,
  onValueChange,
  placeholder,
  searchLabel,
  search,
  onOpenChange,
  name,
  disabled,
  disabledReason,
  error,
  hint,
  defaultValue,
  selectedLabel,
  selectedLabels,
  selectedLeading,
  createLabel,
  onCreate,
}: SingleCombobox | MultipleCombobox) {
  if (multiple)
    return (
      <MultiSelect
        label={label}
        labelHidden={labelHidden}
        optional={optional}
        presentation={variant}
        options={options}
        value={value}
        onValueChange={onValueChange}
        selectedLabels={selectedLabels}
        placeholder={placeholder}
        searchLabel={searchLabel}
        search={search}
        onOpenChange={onOpenChange}
        name={name}
        disabled={disabled}
        disabledReason={disabledReason}
        error={error}
        hint={hint}
      />
    )
  return (
    <SearchableSelect
      label={label}
      labelHidden={labelHidden}
      optional={optional}
      presentation={variant}
      options={options}
      defaultValue={defaultValue}
      value={value}
      onValueChange={onValueChange}
      selectedLabel={selectedLabel}
      selectedLeading={selectedLeading}
      placeholder={placeholder}
      searchLabel={searchLabel}
      search={search}
      onOpenChange={onOpenChange}
      name={name}
      disabled={disabled}
      disabledReason={disabledReason}
      error={error}
      hint={hint}
      createLabel={createLabel}
      onCreate={onCreate}
    />
  )
}
