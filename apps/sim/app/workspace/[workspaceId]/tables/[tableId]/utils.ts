import { formatDateCellDisplay, normalizeDateCellValue } from '@sim/table-cells/dates'
import { truncateAtCodePoint } from '@sim/utils/string'
import { getWallClockParts } from '@sim/utils/timezone'
import { countLabel } from '@/lib/core/utils/count-label'
import type { ColumnDefinition, JsonValue, Predicate, TablePredicate } from '@/lib/table'
import { getColumnId } from '@/lib/table/column-keys'
import type { ColumnType } from '@/lib/table/column-types'
import { columnTypeById, columnTypeOf } from '@/lib/table/column-types'
import { COMPARISON_OPERATORS } from '@/lib/table/query-builder/constants'

/** Pick a fresh "untitled[_N]" name not already taken by `columns`. */
export function generateColumnName(columns: ReadonlyArray<{ name: string }>): string {
  const existing = new Set(columns.map((c) => c.name.toLowerCase()))
  let name = 'untitled'
  let i = 2
  while (existing.has(name.toLowerCase())) {
    name = `untitled_${i}`
    i++
  }
  return name
}

/**
 * Coerce a value a person typed or pasted into a cell to that column's type.
 * Throws on invalid JSON, and answers `null` for everything else the column
 * type can read nothing from.
 *
 * The result is what the server would store for the same value, which is the
 * point: the optimistic cache and the row that comes back agree. The grid
 * writes through a first-party route, which runs the `null` policy — so a
 * refused value falls back to `ColumnTypeDefinition.salvage` here exactly as it
 * does there, and a multiselect paste naming one live option and one deleted
 * one keeps the live one instead of erasing the cell.
 */
export function cleanCellValue(
  value: unknown,
  column: ColumnDefinition,
  timeZone?: string
): unknown {
  // These three read the browser's own context (the viewer's timezone, a JSON
  // draft that must throw so the editor can show a parse error, a checkbox's
  // truthiness) so they cannot come from the shared coercion.
  if (column.type === 'json') {
    if (typeof value === 'string') {
      if (value === '') return null
      return JSON.parse(value)
    }
    return value
  }
  if (column.type === 'boolean') return Boolean(value)
  if (column.type === 'date') {
    if (value === '' || value === null || value === undefined) return null
    return displayToStorage(String(value), timeZone)
  }
  if (value === '' || value === null || value === undefined) return null

  // Everything else runs the SAME coercion the server will run, so the
  // optimistic cache holds exactly the value that gets persisted.
  const columnType = columnTypeOf(column)
  const coerced = columnType.coerce(value as JsonValue, column)
  if (coerced.ok) return coerced.value
  const salvaged = columnType.salvage?.(value as JsonValue, column)
  return salvaged?.ok ? salvaged.value : null
}

/**
 * Format a stored value for display in an input field. Defensive against
 * shape drift: a column whose declared type lags its actual data (e.g. a
 * workflow column mid-remap, where the schema cache hasn't refetched but
 * row data already has the new mapping's value) would otherwise render
 * `[object Object]` via `String(value)`.
 */
export function formatValueForInput(value: unknown, type: string): string {
  if (value === null || value === undefined) return ''
  const definition = columnTypeById(type)
  // Shape-drift guard, kept ahead of the registry: a column whose declared type
  // lags its actual data (a workflow column mid-remap, where the schema cache
  // hasn't refetched but row data already holds the new mapping's value) would
  // otherwise render `[object Object]` through a scalar type's formatter.
  if (typeof value === 'object' && !definition.storesOpaqueIds && type !== 'json') {
    return JSON.stringify(value)
  }
  return definition.formatForInput(value, { name: '', type: type as ColumnType })
}

/** A canonical date-cell value split into its wall-clock editing parts. */
export interface DateCellLocalParts {
  /** Calendar day `YYYY-MM-DD`, or null when the value is unparseable. */
  day: string | null
  /** Time-of-day `HH:mm:ss`, or null for calendar-date values. */
  time: string | null
}

/**
 * Splits a canonical date-cell value into the day and time the date/time
 * pickers edit — the value's **literal wall time**, no timezone conversion
 * (display and editing are wall-clock-faithful for every viewer). Calendar
 * dates have no time part; legacy strings normalize first.
 */
export function dateValueToLocalParts(value: string): DateCellLocalParts {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { day: value, time: null }
  const wall = value.match(
    /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/
  )
  if (wall) return { day: wall[1], time: `${wall[2]}:${wall[3] ?? '00'}` }
  const canonical = normalizeDateCellValue(value)
  if (!canonical || canonical === value) return { day: null, time: null }
  return dateValueToLocalParts(canonical)
}

/**
 * Recombines picker-edited parts into a canonical date-cell value: a calendar
 * date when there is no time, else that wall time stamped with the given
 * zone's offset (runtime-local when omitted).
 */
export function localPartsToDateValue(day: string, time: string | null, timeZone?: string): string {
  if (!time) return day
  return normalizeDateCellValue(`${day}T${time}`, { timezone: timeZone }) ?? day
}

/** Today's calendar day as `YYYY-MM-DD` in the given zone (runtime-local when omitted). */
export function todayLocalCalendarDate(timeZone?: string): string {
  const wall = getWallClockParts(new Date(), timeZone)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${wall.year}-${pad(wall.month)}-${pad(wall.day)}`
}

/**
 * Format a stored date-cell value for display: calendar dates as MM/DD/YYYY,
 * instants as their literal wall time `MM/DD/YYYY h:mm AM/PM` — identical
 * for every viewer. Pass `seconds: true` for editor drafts so re-saving an
 * untouched cell keeps second precision.
 */
export function storageToDisplay(stored: string, options?: { seconds?: boolean }): string {
  return formatDateCellDisplay(stored, options)
}

/**
 * Parse a date-cell input string to its canonical storage form: `YYYY-MM-DD`
 * for date-only inputs (MM/DD/YYYY, MM/DD, ISO), an offset-preserved instant
 * for inputs carrying a time. Naive times are stamped with the offset of
 * `timeZone` (the writer's effective timezone; the runtime's zone when
 * omitted). Returns null when unparseable.
 */
export function displayToStorage(display: string, timeZone?: string): string | null {
  const trimmed = display.trim()
  const partial = trimmed.match(/^(\d{1,2})\/(\d{1,2})$/)
  if (partial) {
    const year = Number(todayLocalCalendarDate(timeZone).slice(0, 4))
    return normalizeDateCellValue(
      `${year}-${partial[1].padStart(2, '0')}-${partial[2].padStart(2, '0')}`
    )
  }
  return normalizeDateCellValue(trimmed, { timezone: timeZone })
}

/** A chip's value text stops here, so one long value can't push the bar's controls away. */
const FILTER_CHIP_VALUE_MAX = 32

/**
 * One applied-filter chip: a rule chip carries the filter left once its rule is gone; the
 * compound chip has none, because it opens the Filter panel instead of removing anything.
 */
type TableFilterChip =
  { label: string; without: TablePredicate | null } | { label: string; compound: true }

/**
 * The applied filter as chips for the options bar: one per top-level rule of an AND filter,
 * e.g. `Status equals Done`. A filter the chips can't spell rule by rule (an OR, or a nested
 * group) is one `N filters` chip that opens the Filter panel, where it is read and edited in full.
 */
export function tableFilterChips(
  filter: TablePredicate | null,
  columns: readonly ColumnDefinition[]
): TableFilterChip[] {
  if (!filter) return []
  const members = 'all' in filter ? filter.all : filter.any
  const leaves = members.filter((node): node is Predicate => 'field' in node)
  if ('any' in filter || leaves.length !== members.length) {
    return [{ label: countLabel(members.length, 'filter'), compound: true }]
  }
  const columnById = new Map(columns.map((column) => [getColumnId(column), column]))
  return leaves.map((leaf, index) => {
    const rest = leaves.filter((_, i) => i !== index)
    return {
      label: filterChipLabel(leaf, columnById.get(leaf.field)),
      without: rest.length > 0 ? { all: rest } : null,
    }
  })
}

function filterChipLabel(leaf: Predicate, column: ColumnDefinition | undefined): string {
  const op = COMPARISON_OPERATORS.find((o) => o.value === leaf.op)?.label ?? leaf.op
  const name = column?.name ?? leaf.field
  if (leaf.value === undefined || leaf.value === null) return `${name} ${op}`
  const optionName = (id: JsonValue) =>
    column?.options?.find((option) => option.id === id)?.name ?? String(id)
  const text = Array.isArray(leaf.value)
    ? leaf.value.map(optionName).join(', ')
    : optionName(leaf.value)
  const value =
    text.length > FILTER_CHIP_VALUE_MAX
      ? truncateAtCodePoint(text, FILTER_CHIP_VALUE_MAX - 1, '…')
      : text
  return `${name} ${op} ${value}`
}
