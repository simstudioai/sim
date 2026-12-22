'use client'

import {
  type FilterChip,
  FilterChips,
} from '@/app/(product)/_components/workspace/filter-chips/filter-chips'
import { columnTypeGlyph } from '@/app/(product)/_components/workspace/tables/column-types/column-types'
import {
  COMPARISON_OPERATORS,
  type ColumnDefinition,
  type FilterRule,
  filterRulesToPredicate,
  getColumnId,
  predicateToFilterRules,
  type SortDirection,
  type TablePredicate,
  VALUELESS_OPS,
} from '@/app/(product)/_lib/data/tables'

interface TableChipsProps {
  columns: ColumnDefinition[]
  filter: TablePredicate | null
  onFilterChange: (filter: TablePredicate | null) => void
  /** Opens the filter builder, where a rule is edited. */
  onEditFilter: () => void
  sort: { column: string; direction: SortDirection } | null
  onSortChange: (column: string, direction: SortDirection) => void
  onClearSort: () => void
}

/** A rule as it reads on its chip: column, operator and value, select ids shown by their names. */
function ruleText(rule: FilterRule, column: ColumnDefinition | undefined, first: boolean): string {
  const operator =
    COMPARISON_OPERATORS.find((candidate) => candidate.value === rule.operator)?.label ??
    rule.operator
  const value = VALUELESS_OPS.has(rule.operator)
    ? ''
    : ` ${
        column?.type === 'select'
          ? rule.value
              .split(', ')
              .map((id) => column.options?.find((option) => option.id === id)?.name ?? id)
              .join(', ')
          : rule.value
      }`
  const text = `${column?.name ?? rule.column} ${operator}${value}`
  return rule.logicalOperator === 'or' && !first ? `or ${text}` : text
}

/**
 * The table's applied filter rules and sort as `FilterChips`: a rule's chip opens the Filter panel,
 * and the sort's flips its direction.
 */
export function TableChips({
  columns,
  filter,
  onFilterChange,
  onEditFilter,
  sort,
  onSortChange,
  onClearSort,
}: TableChipsProps) {
  const rules = predicateToFilterRules(filter)
  const sortColumn = sort && columns.find((column) => getColumnId(column) === sort.column)

  const removeRule = (index: number) => {
    const next = rules.filter((_, position) => position !== index)
    // Removing the rule that opened an OR group hands that boundary to the rule after it.
    const after = next[index]
    if (rules[index]?.logicalOperator === 'or' && after?.logicalOperator === 'and')
      next[index] = { ...after, logicalOperator: 'or' }
    onFilterChange(filterRulesToPredicate(next, columns))
  }

  const chips: FilterChip[] = rules.map((rule, index) => {
    const column = columns.find((candidate) => getColumnId(candidate) === rule.column)
    return {
      id: rule.id,
      icon: column ? columnTypeGlyph(column.type) : 'filter',
      label: ruleText(rule, column, index === 0),
      onClick: onEditFilter,
      onRemove: () => removeRule(index),
    }
  })
  if (sort && sortColumn)
    chips.push({
      id: 'sort',
      icon: sort.direction === 'asc' ? 'I023' : 'I102',
      label: `${sortColumn.name} ${sort.direction === 'asc' ? 'ascending' : 'descending'}`,
      onClick: () => onSortChange(sort.column, sort.direction === 'asc' ? 'desc' : 'asc'),
      onRemove: onClearSort,
    })
  return <FilterChips chips={chips} />
}
