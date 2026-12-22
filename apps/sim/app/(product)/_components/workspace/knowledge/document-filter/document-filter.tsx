'use client'

import { useState } from 'react'
import { Input } from '@sim/emcn/field/inputs'
import { Icon } from '@sim/emcn/icon'
import { DatePicker } from '@sim/emcn/picker/date-picker'
import { Select } from '@sim/emcn/select'
import { generateId } from '@sim/utils/id'
import type { FilterChip } from '@/app/(product)/_components/workspace/filter-chips/filter-chips'
import {
  FilterPanel,
  FilterPanelRule,
} from '@/app/(product)/_components/workspace/filter-panel/filter-panel'
import styles from '@/app/(product)/_components/workspace/knowledge/document-filter/document-filter.module.css'
import {
  formatTagValue,
  tagTypeGlyph,
} from '@/app/(product)/_components/workspace/knowledge/knowledge-base/model'
import {
  type DocumentTagFilter,
  type FilterFieldType,
  getOperatorsForFieldType,
  type TagDefinitionData,
} from '@/app/(product)/_lib/data/knowledge'
import { operatorGlyph } from '@/app/(product)/_lib/shared/comparison'

/** One rule: a tag, how its value compares, and the value (a range's upper bound in `valueTo`). */
export interface TagFilterEntry {
  id: string
  tagSlot: string
  tagName: string
  fieldType: FilterFieldType
  operator: string
  value: string
  valueTo: string
}

const FIELD_TYPES: readonly FilterFieldType[] = ['text', 'number', 'date', 'boolean']

function fieldTypeOf(definition: TagDefinitionData | undefined): FilterFieldType {
  return FIELD_TYPES.find((type) => type === definition?.fieldType) ?? 'text'
}

function emptyEntry(): TagFilterEntry {
  return {
    id: generateId(),
    tagSlot: '',
    tagName: '',
    fieldType: 'text',
    operator: 'contains',
    value: '',
    valueTo: '',
  }
}

/** Text matches part of a value by default; other types start at their equality operator. */
function defaultOperator(fieldType: FilterFieldType) {
  if (fieldType === 'text') return 'contains'
  return getOperatorsForFieldType(fieldType)[0]?.value ?? 'eq'
}

/**
 * A rule applies once it names a tag and a value; a range waits for both bounds, since the API
 * rejects a half-entered one and the whole list would fail while typing.
 */
function isActive(entry: TagFilterEntry) {
  return Boolean(
    entry.tagSlot && entry.value.trim() && (entry.operator !== 'between' || entry.valueTo.trim())
  )
}

/** The rules ready to send. */
export function activeTagFilters(entries: readonly TagFilterEntry[]): DocumentTagFilter[] {
  return entries.filter(isActive).map((entry) => ({
    tagSlot: entry.tagSlot,
    fieldType: entry.fieldType,
    operator: entry.operator,
    value: entry.value,
    ...(entry.operator === 'between' ? { valueTo: entry.valueTo } : {}),
  }))
}

interface ValueControlProps {
  entry: TagFilterEntry
  onChange: (patch: Partial<TagFilterEntry>) => void
}

function ValueControl({ entry, onChange }: ValueControlProps) {
  const range = entry.operator === 'between'
  if (entry.fieldType === 'date') {
    return range ? (
      <div className={styles.range}>
        <DatePicker
          label={`${entry.tagName} from`}
          labelHidden
          placeholder='From'
          value={entry.value || null}
          onValueChange={(value) => onChange({ value: value ?? '' })}
        />
        <span className={styles.to} data-type='T043'>
          to
        </span>
        <DatePicker
          label={`${entry.tagName} to`}
          labelHidden
          placeholder='To'
          value={entry.valueTo || null}
          onValueChange={(value) => onChange({ valueTo: value ?? '' })}
        />
      </div>
    ) : (
      <DatePicker
        label={`${entry.tagName} date`}
        labelHidden
        value={entry.value || null}
        onValueChange={(value) => onChange({ value: value ?? '' })}
      />
    )
  }
  if (entry.fieldType === 'boolean') {
    return (
      <Select
        label={`${entry.tagName} value`}
        value={entry.value || null}
        placeholder='Select a value'
        onValueChange={(value) => onChange({ value })}
        options={[
          { value: 'true', label: 'True' },
          { value: 'false', label: 'False' },
        ]}
      />
    )
  }
  const numeric = entry.fieldType === 'number'
  return range ? (
    <div className={styles.range}>
      <Input
        label={`${entry.tagName} from`}
        placeholder='From'
        inputMode={numeric ? 'decimal' : undefined}
        value={entry.value}
        onChange={(value) => onChange({ value })}
      />
      <span className={styles.to} data-type='T043'>
        to
      </span>
      <Input
        label={`${entry.tagName} to`}
        placeholder='To'
        inputMode={numeric ? 'decimal' : undefined}
        value={entry.valueTo}
        onChange={(valueTo) => onChange({ valueTo })}
      />
    </div>
  ) : (
    <Input
      label={`${entry.tagName} value`}
      placeholder={numeric ? 'Enter number' : 'Enter value'}
      inputMode={numeric ? 'decimal' : undefined}
      value={entry.value}
      onChange={(value) => onChange({ value })}
    />
  )
}

/** Whether a list shows its enabled documents, its disabled ones or both. */
type StatusFilter = 'all' | 'enabled' | 'disabled'

const STATUS_FIELD = 'status'
const STATUS_VALUES = [
  { value: 'enabled', label: 'Enabled', leading: <Icon name='enable' /> },
  { value: 'disabled', label: 'Disabled', leading: <Icon name='disable' /> },
] as const
const STATUS_OPERATORS = [
  { value: 'eq', label: 'is', leading: <Icon name={operatorGlyph('eq')} /> },
]

interface DocumentFilterChange {
  status?: StatusFilter
  entries?: TagFilterEntry[]
}

interface DocumentFilterProps {
  definitions: readonly TagDefinitionData[]
  status: StatusFilter
  entries: readonly TagFilterEntry[]
  onChange: (change: DocumentFilterChange) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * Filters a base's documents, the control bar's Filter and its panel: whether they are enabled, and
 * their tag values, each rule naming a tag, an operator for its type (text, number, date or yes/no)
 * and a value or range. Every rule must hold, and the status, which holds one value, comes first.
 */
export function DocumentFilter({
  definitions,
  status,
  entries,
  onChange,
  open,
  onOpenChange,
}: DocumentFilterProps) {
  /** The rule the panel opens on before any is added, kept so its pickers hold still. */
  const [blank] = useState(emptyEntry)
  const byStatus = status !== 'all'
  const shown = entries.length > 0 || byStatus ? entries : [blank]

  function fieldOptions(offerStatus: boolean) {
    return [
      ...(offerStatus
        ? [{ value: STATUS_FIELD, label: 'Status', leading: <Icon name='enable' /> }]
        : []),
      ...definitions.map((definition, index) => ({
        value: definition.tagSlot,
        label: definition.displayName,
        leading: <Icon name={tagTypeGlyph(definition.fieldType)} />,
        separatorBefore: offerStatus && index === 0,
      })),
    ]
  }

  function update(id: string, patch: Partial<TagFilterEntry>) {
    onChange({
      entries: shown.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    })
  }

  /** A rule for a tag, waiting for its value. */
  function tagRule(tagSlot: string): Omit<TagFilterEntry, 'id'> {
    const definition = definitions.find((item) => item.tagSlot === tagSlot)
    const fieldType = fieldTypeOf(definition)
    return {
      tagName: definition?.displayName ?? '',
      tagSlot,
      fieldType,
      operator: defaultOperator(fieldType),
      value: '',
      valueTo: '',
    }
  }

  function chooseField(id: string, field: string) {
    if (field === STATUS_FIELD)
      onChange({ status: 'enabled', entries: entries.filter((entry) => entry.id !== id) })
    else update(id, tagRule(field))
  }

  return (
    <FilterPanel
      label='Filter documents'
      applied={activeTagFilters(entries).length + (byStatus ? 1 : 0)}
      open={open}
      onOpenChange={onOpenChange}
      onAdd={
        definitions.length > 0 ? () => onChange({ entries: [...shown, emptyEntry()] }) : undefined
      }
      onClear={() => onChange({ status: 'all', entries: [] })}
    >
      {byStatus && (
        <FilterPanelRule
          join={{ first: true }}
          field={
            <Select
              label='Field'
              value={STATUS_FIELD}
              onValueChange={(field) => {
                if (field !== STATUS_FIELD)
                  onChange({
                    status: 'all',
                    entries: [{ id: generateId(), ...tagRule(field) }, ...entries],
                  })
              }}
              options={fieldOptions(true)}
            />
          }
          operator={<Select label='Operator' value='eq' options={STATUS_OPERATORS} />}
          value={
            <Select
              label='Status'
              value={status}
              onValueChange={(next) => onChange({ status: next })}
              options={STATUS_VALUES}
            />
          }
          onRemove={() => onChange({ status: 'all' })}
        />
      )}
      {shown.map((entry, index) => (
        <FilterPanelRule
          key={entry.id}
          join={index === 0 && !byStatus ? { first: true } : { first: false, value: 'and' }}
          field={
            <Select
              label='Field'
              placeholder='Select a field'
              value={entry.tagSlot || null}
              onValueChange={(field) => chooseField(entry.id, field)}
              options={fieldOptions(!byStatus)}
            />
          }
          operator={
            entry.tagSlot ? (
              <Select
                label='Operator'
                value={entry.operator}
                onValueChange={(operator) => update(entry.id, { operator, valueTo: '' })}
                options={getOperatorsForFieldType(entry.fieldType).map((operator) => ({
                  value: operator.value,
                  label: operator.label,
                  leading: <Icon name={operatorGlyph(operator.value)} />,
                }))}
              />
            ) : null
          }
          value={
            entry.tagSlot ? (
              <ValueControl entry={entry} onChange={(patch) => update(entry.id, patch)} />
            ) : null
          }
          onRemove={() => onChange({ entries: shown.filter((item) => item.id !== entry.id) })}
        />
      ))}
    </FilterPanel>
  )
}

/** A tag rule as its chip reads: the tag, how it compares and with what. */
function ruleText(entry: TagFilterEntry) {
  const operator =
    getOperatorsForFieldType(entry.fieldType).find((item) => item.value === entry.operator)
      ?.label ?? entry.operator
  const value = formatTagValue(entry.value, entry.fieldType)
  const range = entry.operator === 'between'
  return `${entry.tagName} ${operator} ${range ? `${value} to ${formatTagValue(entry.valueTo, entry.fieldType)}` : value}`
}

/** The applied rules as the control bar's chips; each opens the panel, and its × drops the rule. */
export function documentFilterChips(
  { status, entries }: Pick<DocumentFilterProps, 'status' | 'entries'>,
  onChange: DocumentFilterProps['onChange'],
  onEdit: () => void
): FilterChip[] {
  const chips: FilterChip[] = entries.filter(isActive).map((entry) => ({
    id: entry.id,
    icon: tagTypeGlyph(entry.fieldType),
    label: ruleText(entry),
    onClick: onEdit,
    onRemove: () => onChange({ entries: entries.filter((item) => item.id !== entry.id) }),
  }))
  if (status !== 'all')
    chips.unshift({
      id: STATUS_FIELD,
      icon: status === 'enabled' ? 'enable' : 'disable',
      label: status === 'enabled' ? 'Enabled' : 'Disabled',
      onClick: onEdit,
      onRemove: () => onChange({ status: 'all' }),
    })
  return chips
}
