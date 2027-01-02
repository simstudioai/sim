/**
 * SQL query builder utilities for user-defined tables.
 *
 * Uses JSONB containment operator (@>) for equality to leverage GIN index.
 * Uses text extraction (->>) for comparisons and pattern matching.
 */

import { normalizeDateCellValue } from '@sim/table-cells/dates'
import { isRecordLike } from '@sim/utils/object'
import { escapeLikePattern, truncate } from '@sim/utils/string'
import type { SQL } from 'drizzle-orm'
import { sql } from 'drizzle-orm'
import { getColumnId } from '@/lib/table/column-keys'
import {
  columnTypeById,
  columnTypeOf,
  filterOperatorsFor,
  MULTI_SELECT_OPERATORS,
  MULTI_SELECT_OPS,
  SINGLE_SELECT_OPERATORS,
  SINGLE_SELECT_OPS,
} from '@/lib/table/column-types'
import { columnTextForEquality, equalityCast } from '@/lib/table/column-types/comparison-sql'
import { NAME_PATTERN } from '@/lib/table/constants'
import { TableQueryValidationError } from '@/lib/table/errors'
import type {
  ColumnDefinition,
  ConditionOperators,
  Filter,
  FilterOp,
  JsonValue,
  Predicate,
  PredicateNode,
  Sort,
  TablePredicate,
} from '@/lib/table/types'

/** The `$`-prefixed wire whitelists, defined with the `select` column type. */
export { MULTI_SELECT_OPERATORS, SINGLE_SELECT_OPERATORS }

type ColumnType = ColumnDefinition['type']
type ColumnMap = ReadonlyMap<string, ColumnDefinition>

/**

/**
 * Returns the Postgres cast needed to compare a JSONB text value of the given
 * column type, or `null` when text comparison is correct. Single source of
 * truth for both filter range operators and sort ordering — keeps the two
 * paths from drifting apart.
 */
function jsonbCastForType(type: ColumnType | undefined): 'numeric' | 'timestamptz' | null {
  return columnTypeById(type).jsonbCast
}

/**
 * Maps a column's **stable id** (the JSONB storage key, via `getColumnId`) to its
 * definition. Filter/sort objects arrive keyed by column id, so the lookups in the
 * clause builders use ids — not display names. The full definition (not just the
 * type) is kept so the select branches can read `options`/`multiple`.
 */
function buildColumnMap(columns: ColumnDefinition[]): ColumnMap {
  return new Map(columns.map((col) => [getColumnId(col), col]))
}

/**
 * Whitelist of allowed operators for query filtering.
 * Only these operators can be used in filter conditions.
 */
const ALLOWED_OPERATORS = new Set([
  '$eq',
  '$ne',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$in',
  '$nin',
  '$contains',
  '$ncontains',
  '$startsWith',
  '$endsWith',
  '$like',
  '$ilike',
  '$nlike',
  '$nilike',
  '$empty',
  '$isNull',
  '$isNotNull',
])

/**
 * Builds a WHERE clause from a filter object.
 * Recursively processes logical operators ($or, $and) and field conditions.
 *
 * Index behavior: equality ($eq, $in) uses the JSONB containment operator (@>) and
 * can leverage the GIN index on `user_table_rows.data` (jsonb_path_ops). Range
 * operators ($gt, $gte, $lt, $lte), pattern matches ($contains, $ncontains,
 * $startsWith, $endsWith), and emptiness checks ($empty) fall back to text
 * extraction via `data->>'field'`, which defeats the GIN index and produces
 * a sequential scan over the table's rows (bounded by a btree prefix on
 * `table_id`). Prefer equality filters on hot paths; assume range filters are
 * O(rows per table) until a per-column expression index is added.
 *
 * @param filter - Filter object with field conditions and logical operators
 * @param tableName - Table name for the query (e.g., 'user_table_rows')
 * @param columns - Column definitions; drives type-aware JSONB casts (numeric for numbers, timestamptz for dates)
 * @returns SQL WHERE clause or undefined if no filter specified
 * @throws {TableQueryValidationError} if field name is invalid or operator is not allowed
 *
 * @example
 * // Simple equality
 * buildFilterClause({ name: 'John' }, 'user_table_rows', [{ name: 'name', type: 'string' }])
 *
 * // Range on a date column — emits `::timestamptz` on both sides
 * buildFilterClause(
 *   { birthDate: { $gte: '2024-01-01' } },
 *   'user_table_rows',
 *   [{ name: 'birthDate', type: 'date' }],
 * )
 *
 * // Logical operators
 * buildFilterClause(
 *   { $or: [{ status: 'active' }, { verified: true }] },
 *   'user_table_rows',
 *   [{ name: 'status', type: 'string' }, { name: 'verified', type: 'boolean' }],
 * )
 */
export function buildFilterClause(
  filter: Filter,
  tableName: string,
  columns: ColumnDefinition[]
): SQL | undefined {
  const columnMap = buildColumnMap(columns)
  return buildFilterClauseInternal(filter, tableName, columnMap)
}

/** Keys (compared lowercased) that mean a combinator written without its `$`, e.g. `{ "AND": [...] }`. */
const LOGICAL_KEY_LOOKALIKES = new Set(['and', 'or', 'conditions'])

function buildFilterClauseInternal(
  filter: Filter,
  tableName: string,
  columnMap: ColumnMap
): SQL | undefined {
  const conditions: SQL[] = []

  for (const [field, condition] of Object.entries(filter)) {
    if (condition === undefined) {
      continue
    }

    // This represents a case where the filter is a logical OR of multiple filters
    // e.g. { $or: [{ status: 'active' }, { status: 'pending' }] }
    if (field === '$or' && Array.isArray(condition)) {
      const orClause = buildLogicalClause(condition as Filter[], tableName, 'OR', columnMap)
      if (orClause) {
        conditions.push(orClause)
      }
      continue
    }

    // This represents a case where the filter is a logical AND of multiple filters
    // e.g. { $and: [{ status: 'active' }, { status: 'pending' }] }
    if (field === '$and' && Array.isArray(condition)) {
      const andClause = buildLogicalClause(condition as Filter[], tableName, 'AND', columnMap)
      if (andClause) {
        conditions.push(andClause)
      }
      continue
    }

    // Skip arrays for regular fields - arrays are only valid for $or and $and.
    // A v2 predicate tree (`{ all | any: [...] }`) that reaches this legacy
    // compiler is a VERSION MISMATCH — a caller speaking the newer grammar
    // against an older server. Skipping it as "an array on a regular field"
    // compiles to no WHERE clause at all, which on a bulk delete means every
    // row rather than none. Fail fast and name the mismatch instead.
    if ((field === 'all' || field === 'any') && Array.isArray(condition)) {
      throw new TableQueryValidationError(
        `Filter looks like a v2 predicate tree ("${field}" group) but reached the legacy filter compiler. ` +
          'This usually means a client is sending the predicate grammar to a server that predates it.'
      )
    }

    // An array on a regular field (`{ id: ['a', 'b'] }`) has no defined meaning. Skipping it
    // would drop the term from the AND and widen a bulk delete or update; `$in` says it.
    if (Array.isArray(condition)) {
      if (!columnMap.has(field) && LOGICAL_KEY_LOOKALIKES.has(field.toLowerCase())) {
        throw new TableQueryValidationError(
          `Filter key "${field}" is not an operator. Use "$and" or "$or" to combine conditions, ` +
            'e.g. { "$and": [{ "status": "active" }, { "age": { "$gt": 18 } }] }.',
          'INVALID_FILTER'
        )
      }
      throw new TableQueryValidationError(
        `Filter on column "${columnLabel(field, columnMap.get(field))}" is an array. Use { "$in": [...] } to match any of several values.`,
        'INVALID_FILTER'
      )
    }

    // Build SQL conditions for this field. Returns array of SQL fragments for each operator.
    const fieldConditions = buildFieldCondition(
      tableName,
      field,
      condition as JsonValue | ConditionOperators,
      columnMap.get(field)
    )
    conditions.push(...fieldConditions)
  }

  if (conditions.length === 0) return undefined
  if (conditions.length === 1) return conditions[0]

  return sql.join(conditions, sql.raw(' AND '))
}

/**
 * Builds a WHERE clause from a v2 `TablePredicate` (nestable `all`/`any` groups
 * of `{ field, op, value }` leaves). Sibling of `buildFilterClause`: same engine,
 * same `fieldPredicate` leaf — only the grammar differs. Returns `undefined` when
 * the tree restricts nothing (an empty `all`, or only `nin` of empty lists); an
 * empty `any` matches no row, and an `any` alternative that restricts nothing is refused.
 *
 * @throws {TableQueryValidationError} if a field name is invalid or an operator is not allowed
 */
export function buildPredicateClause(
  predicate: TablePredicate,
  tableName: string,
  columns: ColumnDefinition[]
): SQL | undefined {
  return buildPredicateNode(predicate, tableName, buildColumnMap(columns))
}

function isPredicateGroup(node: PredicateNode): node is TablePredicate {
  return 'all' in node || 'any' in node
}

function buildPredicateNode(
  node: PredicateNode,
  tableName: string,
  columnMap: ColumnMap
): SQL | undefined {
  if (isPredicateGroup(node)) {
    const isAll = 'all' in node
    const members = isAll ? node.all : node.any
    return combineClauses(
      members.map((member) => buildPredicateNode(member, tableName, columnMap)),
      isAll ? 'AND' : 'OR'
    )
  }

  const leaf = node as Predicate
  return fieldPredicate(tableName, leaf.field, leaf.op, leaf.value, columnMap.get(leaf.field))
}

/**
 * Builds an ORDER BY clause from a sort object.
 *
 * @param sort - Sort object with field names and directions
 * @param tableName - Table name for the query (e.g., 'user_table_rows')
 * @param columns - Column definitions; drives type-aware casts (numeric for numbers, timestamptz for dates)
 * @returns SQL ORDER BY clause or undefined if no sort specified
 * @throws {TableQueryValidationError} if field name or sort direction is invalid
 *
 * @example
 * buildSortClause(
 *   { name: 'asc' },
 *   'user_table_rows',
 *   [{ name: 'name', type: 'string' }],
 * )
 * // Returns: ORDER BY user_table_rows.data->>'name' ASC
 *
 * @example
 * buildSortClause(
 *   { salary: 'desc' },
 *   'user_table_rows',
 *   [{ name: 'salary', type: 'number' }],
 * )
 * // Returns: ORDER BY (user_table_rows.data->>'salary')::numeric DESC NULLS LAST
 */
export function buildSortClause(
  sort: Sort,
  tableName: string,
  columns: ColumnDefinition[]
): SQL | undefined {
  const clauses: SQL[] = []
  const columnMap = buildColumnMap(columns)

  for (const [field, direction] of Object.entries(sort)) {
    validateFieldName(field)

    if (direction !== 'asc' && direction !== 'desc') {
      throw new TableQueryValidationError(
        `Invalid sort direction "${direction}". Must be "asc" or "desc".`
      )
    }

    clauses.push(buildSortFieldClause(tableName, field, direction, columnMap.get(field)))
  }

  return clauses.length > 0 ? sql.join(clauses, sql.raw(', ')) : undefined
}

/**
 * Validates a field name to prevent SQL injection.
 * Field names must match the NAME_PATTERN (alphanumeric + underscore, starting with letter/underscore).
 *
 * @param field - The field name to validate
 * @throws {TableQueryValidationError} if field name is invalid
 */
function validateFieldName(field: string): void {
  if (!field || typeof field !== 'string') {
    throw new TableQueryValidationError('Field name must be a non-empty string')
  }

  if (!NAME_PATTERN.test(field)) {
    throw new TableQueryValidationError(
      `Invalid field name "${field}". Field names must start with a letter or underscore, followed by alphanumeric characters or underscores.`
    )
  }
}

/**
 * Validates an operator to ensure it's in the allowed list.
 *
 * @param operator - The operator to validate
 * @throws {TableQueryValidationError} if operator is not allowed
 */
function validateOperator(operator: string): void {
  if (!ALLOWED_OPERATORS.has(operator)) {
    throw new TableQueryValidationError(
      `Invalid operator "${operator}". Allowed operators: ${Array.from(ALLOWED_OPERATORS).join(', ')}`
    )
  }
}

/**
 * The caller-facing name for a field in an error message.
 *
 * Filters reach the SQL builders **storage-keyed** — the boundaries translate
 * column name → column id first — so interpolating the raw `field` reports a
 * `col_…` id the caller never sent and cannot look up. The definition already in
 * hand carries the display name; fall back to `field` for a system column
 * (`createdAt`), an unknown key, or a legacy column whose id IS its name.
 */
function columnLabel(field: string, column: ColumnDefinition | undefined): string {
  return column?.name ?? field
}

/**
 * Validates that a range-operator value matches its column's expected JS type
 * before it reaches Postgres. Surfaces an actionable, column-named error at the
 * SQL builder layer instead of a generic `invalid input syntax for type numeric`
 * from the database.
 */
function validateComparisonValue(
  label: string,
  columnType: ColumnType | undefined,
  cast: 'numeric' | 'timestamptz',
  value: number | string
): void {
  if (cast === 'numeric' && typeof value !== 'number') {
    const typeLabel = columnType ?? 'number'
    throw new TableQueryValidationError(
      `Range operator on column "${label}" (${typeLabel}) requires a number, got ${typeof value}`
    )
  }
  if (cast === 'timestamptz') {
    if (typeof value !== 'string') {
      throw new TableQueryValidationError(
        `Range operator on column "${label}" (date) requires a date string, got ${typeof value}`
      )
    }
    if (!columnTypeById(columnType).coerce(value, { name: label, type: columnType ?? 'date' }).ok) {
      throw new TableQueryValidationError(
        `Range operator on column "${label}" (date) requires a parseable date string, got "${truncate(value, 64)}"`
      )
    }
  }
}

/**
 * Equality/membership operators. Their operand is compared by JSONB
 * containment, which is exact and untyped: `{"score": 8} @> {"score": "8"}` is
 * simply false, so a wrongly-typed operand never matches and the caller cannot
 * tell that from a genuinely empty table.
 */
const CONTAINMENT_OPS = new Set<FilterOp>(['eq', 'ne', 'in', 'nin'])

/**
 * Column types whose containment operand is left byte-exact.
 *
 * `select` — its operands are option **names**, already resolved to stored ids
 * upstream by `resolvePredicateSelectValues` / `resolveFilterSelectValues`, and
 * its `coerce` returns an array for a multi-select: the wrong shape for a
 * membership clause.
 *
 * `date` — its `coerce` is **not idempotent**. `normalizeDateCellValue` rebuilds
 * the string without a fractional part, so `"2024-01-31T10:00:00.000Z"` — the
 * form the write path stores — comes back as `"2024-01-31T10:00:00Z"` and no
 * longer matches the stored bytes. `fieldPredicate` is not only used for
 * user-facing filters: it also compiles the unique-constraint probes
 * (`checkUniqueConstraintsDb`, `checkBatchUniqueConstraintsDb`) and the upsert
 * conflict probe, whose operands were **already** coerced by `coerceRowToSchema`
 * earlier in the same request. Re-coercing them there would make a unique `date`
 * probe stop matching, letting a duplicate row through inside the write
 * transaction with no error. Fixing the stored date format is a far larger
 * change than a read-path alignment should carry.
 */
const CONTAINMENT_COERCION_EXCLUDED_TYPES = new Set<ColumnType>(['select', 'date'])

/**
 * Reads an equality/membership operand the way the **write path** reads a cell,
 * so `eq` compares like against like — best-effort, never fatal.
 *
 * The column type's own `coerce` is the single definition of "what this column
 * can hold": a write of `"8"` to a number column stores `8`, so a filter for
 * `"8"` must look for `8` or it reports zero rows for a row that exists.
 *
 * When `coerce` refuses, the ORIGINAL operand is passed through unchanged and
 * the clause compiles exactly as it always did — matching nothing, since JSONB
 * containment is exact. Refusing loudly is not an option here: the v2 predicate
 * grammar is not operand-type-checked at the boundary (leaf `value` is
 * `z.unknown()`), so a throw would land not at submission but inside the
 * background runners that compile the same predicate later — a filter-scoped
 * cancel that can no longer compile would leave those cells uncancellable.
 *
 * `null` and `''` are passed through untouched. Neither is a typed operand:
 * `null` is a real containment query for a JSON-null cell, and `''` is the
 * cleared-cell sentinel the grid writes. Coercing either would change what an
 * existing caller's filter means rather than fix it. `select` and `date` are
 * excluded wholesale — see `CONTAINMENT_COERCION_EXCLUDED_TYPES`.
 */
function coerceContainmentOperand(column: ColumnDefinition, value: JsonValue): JsonValue {
  if (value === null || value === '') return value
  const result = columnTypeOf(column).coerce(value, column)
  return result.ok ? (result.value as JsonValue) : value
}

/**
 * Guards a bound that is about to be bound into a `::timestamptz` cast on a
 * system timestamp column (`createdAt`/`updatedAt`).
 *
 * The type check alone was not enough: any string went straight into the cast,
 * so `not-a-date` raised `invalid input syntax for type timestamp with time
 * zone` inside the driver. That throw carries no classification the route layer
 * recognizes, so a malformed filter — caller input — surfaced as a 500. Parsing
 * with the same normalizer the `date` column type uses to store cells keeps the
 * filter grammar and the storage grammar in agreement.
 */
function assertParseableTimestampBound(field: string, value: JsonValue | undefined): void {
  if (typeof value !== 'string' || normalizeDateCellValue(value) === null) {
    throw new TableQueryValidationError(
      `Operator on column "${field}" requires a parseable date string, got ${
        typeof value === 'string' ? `"${truncate(value, 64)}"` : typeof value
      }`
    )
  }
}

/**
 * Builds SQL conditions for a single field based on the provided condition.
 *
 * Supports both simple equality checks (using JSONB containment) and complex
 * operators like comparison, membership, and pattern matching. Field names are
 * validated to prevent SQL injection, and operators are validated against an
 * allowed whitelist.
 *
 * @param tableName - The name of the table to query (used for SQL table reference)
 * @param field - The field name to filter on (must match NAME_PATTERN)
 * @param condition - Either a simple value (for equality) or a ConditionOperators
 *                    object with operators like $eq, $gt, $in, etc.
 * @returns Array of SQL condition fragments. Multiple conditions are returned
 *          when the condition object contains multiple operators.
 * @throws {TableQueryValidationError} if field name is invalid or operator is not allowed
 */
function buildFieldCondition(
  tableName: string,
  field: string,
  condition: JsonValue | ConditionOperators,
  column: ColumnDefinition | undefined
): SQL[] {
  validateFieldName(field)

  const columnType = column?.type
  const isSelect = columnType === 'select'
  const isMultiSelect = isSelect && column?.multiple === true
  const label = columnLabel(field, column)
  // Types whose stored value is opaque (a select's option ids) restrict which
  // operators mean anything; `null` means the type accepts them all.
  const allowedOperators = column ? filterOperatorsFor(column) : null
  const conditions: SQL[] = []

  if (isRecordLike(condition)) {
    const operators = Object.entries(condition)
    // `{ field: {} }` names a column but no test. Skipping it would drop the term from the AND.
    if (operators.length === 0) {
      throw new TableQueryValidationError(
        `Filter on column "${label}" has no operator. Use a value for equality or an operator such as { "$eq": ... }.`,
        'INVALID_FILTER'
      )
    }
    for (const [op, value] of operators) {
      // Validate against the legacy `$`-whitelist, then normalize onto the shared
      // `FilterOp` so v1 and v2 emit byte-identical leaf SQL.
      validateOperator(op)
      if (allowedOperators && !allowedOperators.has(op)) {
        throw new TableQueryValidationError(
          `Operator "${op}" is not supported on ${isMultiSelect ? 'multi-select' : columnType} column "${label}". Allowed: ${Array.from(allowedOperators).join(', ')}`
        )
      }

      if (op === '$empty') {
        // `$empty: true/false` maps onto the valueless v2 ops.
        const filterOp: FilterOp = coerceEmptyFlag(label, value) ? 'isEmpty' : 'isNotEmpty'
        const clause = fieldPredicate(tableName, field, filterOp, undefined, column)
        if (clause) conditions.push(clause)
        continue
      }

      // Every other `$op` is `op` minus the leading `$` (e.g. `$gte` → `gte`).
      const clause = fieldPredicate(tableName, field, op.slice(1) as FilterOp, value, column)
      if (clause) conditions.push(clause)
    }
  } else {
    // Simple value (primitive or null) - shorthand for equality.
    // Example: { name: 'John' } is equivalent to { name: { $eq: 'John' } }
    // isRecordLike's negation can't structurally exclude ConditionOperators (no index
    // signature), so the JsonValue-only shape of this branch is asserted, not inferred.
    // Routes through the unified `fieldPredicate` leaf like every other matcher,
    // so equality semantics stay defined in exactly one place.
    //
    // On a multi-select the shorthand reads as "holds this option" — the cell is
    // an array of option ids, so scalar equality can never be true. It maps to
    // `contains` (membership). An EXPLICIT `$eq` on a multi-select still errors
    // via the select allowlist: writing it out is a mistake worth naming, while
    // the shorthand has an unambiguous intent.
    const shorthandOp: FilterOp = column?.type === 'select' && column.multiple ? 'contains' : 'eq'
    const clause = fieldPredicate(tableName, field, shorthandOp, condition as JsonValue, column)
    if (clause) conditions.push(clause)
  }

  return conditions
}

/**
 * The single leaf primitive: compiles one `field op value` into SQL. Every
 * matcher routes through here — both filter compilers (`buildFilterClause` for
 * the legacy `$`-grammar, `buildPredicateClause` for the v2 grammar), and, through
 * {@link uniqueValuePredicate}, the upsert conflict probe and the unique-constraint
 * checks. Centralizing the leaf means equality/case/null/cast semantics are
 * defined exactly once, so "find the row" and "is this value unique" can never
 * disagree.
 *
 * Returns `undefined` only when the predicate restricts nothing (`nin` of an
 * empty list). `in` of an empty list matches no row (`false`), and a
 * non-list `in`/`nin` operand is refused, so a list that resolved empty or
 * wrong can never drop its term and widen the query.
 *
 * Equality (`eq`/`ne`/`in`/`nin`) uses case-sensitive JSONB containment (GIN
 * indexed), except types with an equality projection, which use their database
 * cast. Text matches (`contains`/`ncontains`/`startsWith`/`endsWith`) are
 * ILIKE (case-insensitive). Ranges cast per column type.
 */
export function fieldPredicate(
  tableName: string,
  field: string,
  op: FilterOp,
  value: JsonValue | undefined,
  column: ColumnDefinition | undefined
): SQL | undefined {
  validateFieldName(field)

  // System columns (`createdAt`/`updatedAt`/`id`) are real row columns, not
  // JSONB keys — dispatch before the `data->>` builders below, which would
  // silently match nothing (the key never exists in `data`).
  if (isSystemColumn(field)) {
    return buildSystemColumnClause(tableName, field, op, value)
  }

  const columnType = column?.type
  const validateFilterValue = column && columnTypeOf(column).validateFilterValue
  if (
    column &&
    validateFilterValue &&
    ['eq', 'ne', 'in', 'nin', 'gt', 'gte', 'lt', 'lte'].includes(op)
  ) {
    for (const operand of Array.isArray(value) ? value : [value]) {
      if (operand === null) continue
      const error = validateFilterValue(operand as JsonValue, column)
      if (error) throw new TableQueryValidationError(error)
    }
  }
  // Messages must name what the CALLER sent. `field` is the storage key by the
  // time it reaches here (the boundaries translate name → id before building
  // SQL), so a raw `field` reports a `col_…` the caller never supplied.
  const label = columnLabel(field, column)
  const isSelect = columnType === 'select'
  // A multi-select cell holds an ARRAY of option ids, so equality against a
  // scalar can never be true; the question is membership. Gating and clause
  // choice both live here rather than in `buildFieldCondition` so the v2
  // predicate grammar gets the identical treatment.
  const isMultiSelect = isSelect && column?.multiple === true

  if (isSelect) {
    const allowed = isMultiSelect ? MULTI_SELECT_OPS : SINGLE_SELECT_OPS
    if (!allowed.has(op)) {
      throw new TableQueryValidationError(
        `Operator "${op}" is not supported on ${isMultiSelect ? 'multi-select' : 'select'} column "${label}". Allowed: ${Array.from(allowed).join(', ')}`
      )
    }
  }

  if (isMultiSelect) {
    switch (op) {
      case 'contains':
        return buildArrayMembershipClause(tableName, field, value as JsonValue)
      case 'ncontains':
        return sql`NOT (${buildArrayMembershipClause(tableName, field, value as JsonValue)})`
      case 'isEmpty':
        return buildEmptyClause(tableName, field, true, true)
      case 'isNotEmpty':
        return buildEmptyClause(tableName, field, false, true)
      default:
        break
    }
  }

  // Equality/membership compiles to exact JSONB containment, so an operand of
  // the wrong JS type is not a narrower match — it is no match at all, reported
  // as an empty 200 while the row it meant exists. Read the operand through the
  // column type first, exactly as a write would. Best-effort only: an operand
  // the type refuses passes through unchanged and the clause compiles as it
  // always did. Skipped for a field with no schema entry (ad-hoc legacy keys),
  // which has no declared type to read it with, and for the types in
  // `CONTAINMENT_COERCION_EXCLUDED_TYPES`.
  const coercesContainment =
    column !== undefined &&
    !CONTAINMENT_COERCION_EXCLUDED_TYPES.has(column.type) &&
    CONTAINMENT_OPS.has(op)
  const containmentValue: JsonValue | undefined =
    coercesContainment && column
      ? Array.isArray(value)
        ? value.map((v) => coerceContainmentOperand(column, v as JsonValue))
        : coerceContainmentOperand(column, value as JsonValue)
      : value

  const equalityClause = (operand: JsonValue): SQL => {
    const cast = column && equalityCast(column)
    if (column && operand !== null && cast) {
      const cell = columnTextForEquality(sql.raw(`${tableName}.data->>'${field}'`), column)
      return sql`COALESCE(${cell} = ${operand}::${sql.raw(cast)}, false)`
    }
    return buildContainmentClause(tableName, field, operand)
  }

  switch (op) {
    case 'eq':
      return equalityClause(containmentValue as JsonValue)

    case 'ne':
      return sql`NOT (${equalityClause(containmentValue as JsonValue)})`

    case 'gt':
      return buildComparisonClause(tableName, field, column, '>', value as number | string)
    case 'gte':
      return buildComparisonClause(tableName, field, column, '>=', value as number | string)
    case 'lt':
      return buildComparisonClause(tableName, field, column, '<', value as number | string)
    case 'lte':
      return buildComparisonClause(tableName, field, column, '<=', value as number | string)

    case 'in': {
      const values = membershipList(label, op, containmentValue)
      if (values.length === 0) return sql`false`
      if (values.length === 1) return equalityClause(values[0])
      return joinAlternatives(values.map(equalityClause))
    }

    case 'nin': {
      const values = membershipList(label, op, containmentValue)
      if (values.length === 0) return undefined
      const excluded = values.map(equalityClause)
      const match = combinedScalarMatch(excluded)
      // No index serves a negated containment, so a long list needs only the membership test.
      if (match && match.values.length >= MIN_MEMBERSHIP_VALUES) {
        return sql`NOT COALESCE(${buildMembershipTest(match)}, false)`
      }
      const ninConditions = excluded.map((clause) => sql`NOT (${clause})`)
      return sql`(${sql.join(ninConditions, sql.raw(' AND '))})`
    }

    case 'contains':
      return buildLikeClause(tableName, field, label, value as string, 'contains')
    case 'ncontains':
      return buildLikeClause(tableName, field, label, value as string, 'contains', { negate: true })
    case 'startsWith':
      return buildLikeClause(tableName, field, label, value as string, 'startsWith')
    case 'endsWith':
      return buildLikeClause(tableName, field, label, value as string, 'endsWith')

    case 'like':
      return buildPatternClause(tableName, field, value as string, { caseInsensitive: false })
    case 'ilike':
      return buildPatternClause(tableName, field, value as string, { caseInsensitive: true })
    case 'nlike':
      return buildPatternClause(tableName, field, value as string, {
        caseInsensitive: false,
        negate: true,
      })
    case 'nilike':
      return buildPatternClause(tableName, field, value as string, {
        caseInsensitive: true,
        negate: true,
      })

    case 'isEmpty':
      return buildEmptyClause(tableName, field, true)
    case 'isNotEmpty':
      return buildEmptyClause(tableName, field, false)

    case 'isNull':
      return buildNullClause(tableName, field, true)
    case 'isNotNull':
      return buildNullClause(tableName, field, false)

    default:
      throw new TableQueryValidationError(`Invalid operator "${op}"`)
  }
}

/**
 * Builds SQL clauses from nested filters and joins them with the specified operator.
 *
 * @example
 * // OR operator
 * buildLogicalClause(
 *   [{ status: 'active' }, { status: 'pending' }],
 *   'user_table_rows',
 *   'OR'
 * )
 * // Returns: (data @> '{"status":"active"}'::jsonb OR data @> '{"status":"pending"}'::jsonb)
 *
 * @example
 * // AND operator
 * buildLogicalClause(
 *   [{ age: { $gte: 18 } }, { verified: true }],
 *   'user_table_rows',
 *   'AND'
 * )
 * // Returns: ((data->>'age')::numeric >= 18 AND data @> '{"verified":true}'::jsonb)
 */
function buildLogicalClause(
  subFilters: Filter[],
  tableName: string,
  operator: 'OR' | 'AND',
  columnMap: ColumnMap
): SQL | undefined {
  return combineClauses(
    subFilters.map((subFilter) => buildFilterClauseInternal(subFilter, tableName, columnMap)),
    operator
  )
}

/**
 * Joins the compiled members of a group, where `undefined` is a member that restricts nothing.
 * Such a member drops out of an AND. In an OR it is refused: it would make the whole OR restrict
 * nothing, and an empty alternative (`{}`, a member built from values that were all missing) is
 * far more often a mistake than a request for every row, so honouring it would widen a bulk write
 * and dropping it would narrow a read. An empty OR matches no row, so a list of alternatives that
 * resolved empty never reads as "no filter".
 */
function combineClauses(members: Array<SQL | undefined>, operator: 'OR' | 'AND'): SQL | undefined {
  if (operator === 'OR') {
    if (members.length === 0) return sql`false`
    if (members.some((member) => member === undefined)) {
      throw new TableQueryValidationError(
        'An "or" alternative has no condition that restricts rows. Remove it, or give it a condition.',
        'INVALID_FILTER'
      )
    }
  }
  const clauses = members.filter((member): member is SQL => member !== undefined)
  if (clauses.length === 0) return undefined
  if (clauses.length === 1) return clauses[0]
  return operator === 'OR'
    ? joinAlternatives(clauses)
    : sql`(${sql.join(clauses, sql.raw(' AND '))})`
}

/**
 * Row columns that are addressable in filters/sorts but live on the row itself
 * rather than inside the JSONB `data` blob. The docs advertise all three as
 * filterable and sortable; without this dispatch they compile to a `data->>'…'`
 * extraction of a key that never exists, so they silently match nothing.
 */
const SYSTEM_COLUMNS: Readonly<Record<string, { column: string; kind: 'timestamp' | 'text' }>> = {
  createdAt: { column: 'created_at', kind: 'timestamp' },
  updatedAt: { column: 'updated_at', kind: 'timestamp' },
  id: { column: 'id', kind: 'text' },
}

function isSystemColumn(field: string): boolean {
  return Object.hasOwn(SYSTEM_COLUMNS, field)
}

/**
 * Builds a predicate against a system column. Timestamp columns bind ISO strings
 * normalized to UTC wall clock; the text column (`id`) binds as text and also
 * accepts the pattern ops. Anything else is rejected with an actionable error.
 */
function buildSystemColumnClause(
  tableName: string,
  field: string,
  op: FilterOp,
  value: JsonValue | undefined
): SQL | undefined {
  const spec = SYSTEM_COLUMNS[field]
  const col = sql.raw(`${tableName}.${spec.column}`)
  // `created_at`/`updated_at` are `timestamp WITHOUT time zone` holding UTC wall
  // clock. A bare `::timestamptz` comparison promotes the column using the session
  // `TimeZone` GUC, so identical queries return different rows per environment and
  // day-boundary ranges land off by the offset. Normalizing the bound to UTC wall
  // clock is session-independent and still honors an explicit offset in the input.
  const ts = (v: JsonValue | undefined) => {
    assertParseableTimestampBound(field, v)
    return sql`${String(v)}::timestamptz AT TIME ZONE 'UTC'`
  }
  const bind = spec.kind === 'timestamp' ? ts : (v: JsonValue | undefined) => sql`${String(v)}`
  /**
   * Mirrors the JSONB pattern builders: `*` is the caller's only wildcard, an
   * empty pattern is rejected (it would collapse to `%` and match every row),
   * and the negated forms keep NULL cells so "does not contain X" retains them.
   */
  const like = (
    v: JsonValue | undefined,
    pattern: (escaped: string) => string,
    ci: boolean,
    negate = false
  ) => {
    const text = String(v ?? '')
    if (text.length === 0) {
      throw new TableQueryValidationError(
        `Operator "${op}" on column "${field}" requires a non-empty value`
      )
    }
    const p = pattern(escapeLikePattern(text))
    const match = ci ? sql`${col} ILIKE ${p}` : sql`${col} LIKE ${p}`
    return negate ? sql`NOT (${match})` : match
  }

  // The text system column (`id`) additionally supports the pattern ops;
  // timestamps fall through to the unsupported-operator error below.
  if (spec.kind === 'text') {
    const star = (e: string) => e.replace(/\*/g, '%')
    switch (op) {
      case 'like':
        return like(value, star, false)
      case 'ilike':
        return like(value, star, true)
      case 'nlike':
        return like(value, star, false, true)
      case 'nilike':
        return like(value, star, true, true)
      case 'contains':
        return like(value, (e) => `%${e}%`, true)
      case 'ncontains':
        return like(value, (e) => `%${e}%`, true, true)
      case 'startsWith':
        return like(value, (e) => `${e}%`, true)
      case 'endsWith':
        return like(value, (e) => `%${e}`, true)
      default:
        break
    }
  }

  switch (op) {
    case 'eq':
      return sql`${col} = ${bind(value)}`
    case 'ne':
      return sql`${col} <> ${bind(value)}`
    case 'gt':
      return sql`${col} > ${bind(value)}`
    case 'gte':
      return sql`${col} >= ${bind(value)}`
    case 'lt':
      return sql`${col} < ${bind(value)}`
    case 'lte':
      return sql`${col} <= ${bind(value)}`
    case 'in': {
      const values = membershipList(field, op, value)
      if (values.length === 0) return sql`false`
      return sql`${col} IN (${sql.join(values.map(bind), sql.raw(', '))})`
    }
    case 'nin': {
      const values = membershipList(field, op, value)
      if (values.length === 0) return undefined
      return sql`${col} NOT IN (${sql.join(values.map(bind), sql.raw(', '))})`
    }
    case 'isNull':
    case 'isEmpty':
      return sql`${col} IS NULL`
    case 'isNotNull':
    case 'isNotEmpty':
      return sql`${col} IS NOT NULL`
    default:
      throw new TableQueryValidationError(
        `Operator "${op}" is not supported on the built-in column "${field}" — use eq, ne, gt, gte, lt, lte, in, nin, isNull, isNotNull.`
      )
  }
}

/**
 * The operand of `in`/`nin`, which must be a list. Anything else (a string from a block reference
 * that did not resolve to an array, a number, `null`) is refused: compiled as "no condition" it
 * would drop the term from its AND and widen a bulk delete or update to every other match.
 */
function membershipList(label: string, op: FilterOp, value: JsonValue | undefined): JsonValue[] {
  if (!Array.isArray(value)) {
    throw new TableQueryValidationError(
      `Operator "${op}" on column "${label}" requires an array value, got ${value === null ? 'null' : typeof value}.`,
      'INVALID_FILTER'
    )
  }
  return value
}

/**
 * Whether a row holds `value` in a unique column: the upsert conflict probe and every unique check
 * match with it. It is the `eq` leaf of {@link fieldPredicate}, made exact for an object or array.
 * Containment is not equality there (`{"a":1,"b":2} @> {"a":1}`), so the leaf ANDs jsonb equality
 * on the cell, keeping the containment half for the GIN index. jsonb equality ignores object key
 * order and keeps array order, as `uniqueValueKey` does. A scalar leaf's containment is already
 * equality.
 */
export function uniqueValuePredicate(
  tableName: string,
  field: string,
  value: JsonValue,
  column: ColumnDefinition
): SQL {
  const clause = fieldPredicate(tableName, field, 'eq', value, column)
  if (!clause) {
    throw new Error(`Failed to build unique-constraint predicate for column "${column.name}"`)
  }
  if (value === null || typeof value !== 'object') return clause
  const cell = sql`${sql.raw(`${tableName}.data`)}->${field}::text`
  return sql`(${clause} AND ${cell} = ${JSON.stringify(value)}::jsonb)`
}

interface ScalarMatch {
  tableName: string
  field: string
  values: JsonValue[]
}

/** Clauses that hold exactly when one column equals one of some scalars, for {@link joinAlternatives}. */
const scalarMatches = new WeakMap<SQL, ScalarMatch>()

/** Builds JSONB containment clause: `data @> '{"field": value}'::jsonb` (uses GIN index) */
function buildContainmentClause(tableName: string, field: string, value: JsonValue): SQL {
  const jsonObj = JSON.stringify({ [field]: value })
  const clause = sql`${sql.raw(`${tableName}.data`)} @> ${jsonObj}::jsonb`
  if (value !== undefined && (value === null || typeof value !== 'object')) {
    scalarMatches.set(clause, { tableName, field, values: [value] })
  }
  return clause
}

/**
 * A matching row pays one extra unpack for the membership test; a non-matching row saves one per
 * value after the first. Shorter lists keep their plain SQL.
 */
const MIN_MEMBERSHIP_VALUES = 10

/** The one column and all the scalars `clauses` match between them, if that is all they do. */
function combinedScalarMatch(clauses: SQL[]): ScalarMatch | undefined {
  const [first, ...rest] = clauses.map((clause) => scalarMatches.get(clause))
  if (
    !first ||
    !rest.every((match) => match?.tableName === first.tableName && match.field === first.field)
  ) {
    return undefined
  }
  return { ...first, values: [first, ...rest].flatMap((match) => match?.values ?? []) }
}

/** Tests a cell against every value after unpacking `data` once; NULL when the key is missing. */
function buildMembershipTest({ tableName, field, values }: ScalarMatch): SQL {
  const elements = values.map((value) => JSON.stringify(JSON.stringify(value)))
  const cell = sql.raw(`${tableName}.data->'${field.replace(/'/g, "''")}'`)
  return sql`${cell} = ANY(${`{${elements.join(',')}}`}::jsonb[])`
}

/**
 * ORs two or more clauses. Each containment test unpacks the row's whole `data` again, so when
 * every clause matches one column against scalars, a single membership test goes first and rejects
 * a non-matching row after one unpack. The containments stay for the GIN index.
 *
 * `NULLIF(…, false) IS NOT NULL` is true exactly when the test is, and never NULL. The planner
 * assumes it passes almost every row, so the row estimate stays the containments' own; a lower one
 * would trade an ordered scan that stops at the LIMIT for fetching and sorting every match.
 */
function joinAlternatives(clauses: SQL[]): SQL {
  const anyOf = sql.join(clauses, sql.raw(' OR '))
  const match = combinedScalarMatch(clauses)
  const clause =
    match && match.values.length >= MIN_MEMBERSHIP_VALUES
      ? sql`(NULLIF(${buildMembershipTest(match)}, false) IS NOT NULL AND (${anyOf}))`
      : sql`(${anyOf})`
  if (match) scalarMatches.set(clause, match)
  return clause
}

/**
 * Builds an array-membership clause for a multi-select cell:
 * `data @> '{"field": [value]}'::jsonb`.
 *
 * The value is wrapped in an array because Postgres containment requires
 * matching structure — `{"t":["a","b"]} @> {"t":"a"}` is **false**, while
 * `{"t":["a","b"]} @> {"t":["a"]}` is true. Same GIN index as the scalar form.
 */
function buildArrayMembershipClause(tableName: string, field: string, value: JsonValue): SQL {
  const jsonObj = JSON.stringify({ [field]: [value] })
  return sql`${sql.raw(`${tableName}.data`)} @> ${jsonObj}::jsonb`
}

/**
 * Builds a typed range comparison against a JSONB cell.
 *
 * `number` columns cast both sides to `numeric`; `date` columns cast both sides
 * to `timestamptz` so date strings compare chronologically and timezone offsets
 * in ISO strings (e.g. `2024-01-01T00:00:00Z`) are preserved rather than
 * silently stripped (which would make results depend on the server's TimeZone
 * setting). `string` columns compare lexicographically as text. `boolean`/`json`
 * columns have no meaningful ordering and are rejected. Columns with no schema
 * entry fall back to `numeric` (legacy default — preserves behavior for ad-hoc
 * fields). The right-hand value is cast explicitly because drizzle parameterizes
 * it as `text`; without the cast, Postgres would compare `text <op> text` and
 * silently produce lexicographic results.
 *
 * Cannot use the GIN index — falls back to a sequential scan over the table's
 * rows (bounded by the btree prefix on `table_id`).
 */
function buildComparisonClause(
  tableName: string,
  field: string,
  column: ColumnDefinition | undefined,
  operator: '>' | '>=' | '<' | '<=',
  value: number | string
): SQL {
  const escapedField = field.replace(/'/g, "''")
  const label = columnLabel(field, column)
  const columnType = column?.type

  if (columnType === 'boolean' || columnType === 'json') {
    throw new TableQueryValidationError(
      `Range operator on column "${label}" (${columnType}) is not supported — ${columnType} values have no ordering.`
    )
  }

  if (columnType === 'string') {
    const cell = sql.raw(`${tableName}.data->>'${escapedField}'`)
    return sql`${cell} ${sql.raw(operator)} ${String(value)}`
  }

  const cast = jsonbCastForType(columnType) ?? 'numeric'
  validateComparisonValue(label, columnType, cast, value)
  const cell = sql.raw(`(${tableName}.data->>'${escapedField}')::${cast}`)
  return cast === 'timestamptz'
    ? sql`${cell} ${sql.raw(operator)} ${value}::timestamptz`
    : sql`${cell} ${sql.raw(operator)} ${value}`
}

/**
 * General LIKE/ILIKE pattern match (the `like`/`ilike` ops). The caller's `*`
 * is the only wildcard — it maps to SQL `%`; any literal `%`/`_`/`\` in the
 * value is escaped so it matches itself. Empty/exact patterns are allowed (an
 * empty pattern matches only the empty string, not every row, so it's not the
 * footgun the positional `buildLikeClause` guards against). `negate` inverts
 * the match and keeps null cells — "does not match" retains empty rows,
 * mirroring `buildLikeClause`'s ncontains semantics. Cannot use the GIN index;
 * sequential scan bounded by the `table_id` btree prefix.
 */
function buildPatternClause(
  tableName: string,
  field: string,
  value: string,
  options: { caseInsensitive: boolean; negate?: boolean }
): SQL {
  const escapedField = field.replace(/'/g, "''")
  const pattern = escapeLikePattern(String(value)).replace(/\*/g, '%')
  const cell = sql.raw(`${tableName}.data->>'${escapedField}'`)
  const match = options.caseInsensitive
    ? sql`${cell} ILIKE ${pattern}`
    : sql`${cell} LIKE ${pattern}`
  if (!options.negate) return match
  return options.caseInsensitive
    ? sql`(${cell} IS NULL OR ${cell} NOT ILIKE ${pattern})`
    : sql`(${cell} IS NULL OR ${cell} NOT LIKE ${pattern})`
}

/**
 * Builds a case-insensitive pattern match against a JSONB cell using ILIKE.
 * `position` controls wildcard placement: `contains` → `%value%`, `startsWith`
 * → `value%`, `endsWith` → `%value`. When `negate` is set the match is inverted
 * and null cells are included — "does not contain X" should keep empty rows,
 * mirroring `$ne` (which also surfaces nulls). Cannot use the GIN index; falls
 * back to a sequential scan bounded by the `table_id` btree prefix.
 */
function buildLikeClause(
  tableName: string,
  field: string,
  label: string,
  value: string,
  position: 'contains' | 'startsWith' | 'endsWith',
  options?: { negate?: boolean }
): SQL {
  const escapedField = field.replace(/'/g, "''")
  // Coerce defensively: filters arriving via the raw v1 API / tools may carry a
  // non-string value (e.g. `{ $contains: 123 }`), and ILIKE compares text anyway.
  const text = String(value)
  // An empty pattern collapses to `%`/`%%`, which matches every non-null row —
  // a silent footgun for raw-API callers (the UI gates empty values out). Reject
  // it, consistent with the range/`$empty` operand validation.
  if (text.length === 0) {
    const opName = position === 'contains' && options?.negate ? 'ncontains' : position
    throw new TableQueryValidationError(
      `$${opName} on column "${label}" requires a non-empty value`
    )
  }
  const escaped = escapeLikePattern(text)
  const pattern =
    position === 'startsWith'
      ? `${escaped}%`
      : position === 'endsWith'
        ? `%${escaped}`
        : `%${escaped}%`
  const cell = sql.raw(`${tableName}.data->>'${escapedField}'`)
  return options?.negate
    ? sql`(${cell} IS NULL OR ${cell} NOT ILIKE ${pattern})`
    : sql`${cell} ILIKE ${pattern}`
}

/**
 * Coerces a `$empty` operand to a boolean. Accepts a real boolean (the UI path)
 * and the string forms `'true'` / `'false'` (lenient raw-API input). Anything
 * else throws rather than silently inverting the check — a 400 with a clear
 * message beats returning the opposite row set.
 */
function coerceEmptyFlag(label: string, value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  throw new TableQueryValidationError(
    `$empty on column "${label}" requires a boolean, got ${typeof value}`
  )
}

/**
 * Builds an emptiness check against a JSONB cell. `isEmpty` matches null cells
 * (absent key or JSON null, both surfaced as SQL NULL by `->>`) and empty
 * strings; the negation requires the cell to be present and non-empty. A
 * multiselect cell holds a JSON array, so `->>'field'` renders `[]` (not '')
 * when nothing is selected — treat that text as empty too.
 */
function buildEmptyClause(
  tableName: string,
  field: string,
  isEmpty: boolean,
  isArray = false
): SQL {
  const escapedField = field.replace(/'/g, "''")
  const cell = sql.raw(`${tableName}.data->>'${escapedField}'`)
  if (isArray) {
    // A multiselect renders `[]` when nothing is selected; treat that as empty too.
    return isEmpty
      ? sql`(${cell} IS NULL OR ${cell} = '' OR ${cell} = '[]')`
      : sql`(${cell} IS NOT NULL AND ${cell} <> '' AND ${cell} <> '[]')`
  }
  return isEmpty
    ? sql`(${cell} IS NULL OR ${cell} = '')`
    : sql`(${cell} IS NOT NULL AND ${cell} <> '')`
}

/**
 * Strict null check on a JSONB cell — distinct from `isEmpty`/`isNotEmpty`,
 * which also treat the empty string as empty. `isNull` matches an absent key or
 * JSON null (both surfaced as SQL NULL by `->>`); the negation requires the cell
 * to be present (an empty string counts as not-null here).
 */
function buildNullClause(tableName: string, field: string, isNull: boolean): SQL {
  const escapedField = field.replace(/'/g, "''")
  const cell = sql.raw(`${tableName}.data->>'${escapedField}'`)
  return isNull ? sql`${cell} IS NULL` : sql`${cell} IS NOT NULL`
}

/**
 * Builds a single ORDER BY clause for a field.
 * Timestamp fields use direct column access, others use JSONB text extraction.
 * Numeric and date columns are cast to appropriate types for correct sorting.
 *
 * @param tableName - The table name
 * @param field - The field name to sort by
 * @param direction - Sort direction ('asc' or 'desc')
 * @param columnType - Optional column type for type-aware sorting
 */
function buildSortFieldClause(
  tableName: string,
  field: string,
  direction: 'asc' | 'desc',
  column: ColumnDefinition | undefined
): SQL {
  const escapedField = field.replace(/'/g, "''")
  const directionSql = direction.toUpperCase()

  if (isSystemColumn(field)) {
    return sql.raw(`${tableName}.${SYSTEM_COLUMNS[field].column} ${directionSql}`)
  }

  const jsonbExtract = `${tableName}.data->>'${escapedField}'`

  // Select cells store opaque option ids; sort by the option **name** so ordering
  // is alphabetical by the label the user sees, not by the internal id. A stored
  // id with no matching option (deleted) falls back to the raw text.
  if (column?.type === 'select') {
    const orderExpr = buildSelectNameOrderExpr(
      jsonbExtract,
      `${tableName}.data->'${escapedField}'`,
      column
    )
    return sql.raw(`${orderExpr} ${directionSql} NULLS LAST`)
  }

  const cast = jsonbCastForType(column?.type)

  if (cast === null) {
    // Sort as text (string, boolean, json, or unknown types)
    return sql.raw(`${jsonbExtract} ${directionSql}`)
  }

  // NULLS LAST so rows with null/invalid values sort to the bottom regardless of direction
  return sql.raw(`(${jsonbExtract})::${cast} ${directionSql} NULLS LAST`)
}

/**
 * Builds a `CASE` expression mapping a select cell's stored option id (the JSONB
 * text extract) to its option name, so an ORDER BY sorts alphabetically by label.
 * Ids and names are SQL-escaped and embedded literally (options are trusted schema
 * data, not caller input); an unmapped id falls through to the raw extract.
 *
 * A multiselect cell is an array of ids, which matches no single-id branch — it
 * sorts on its elements resolved to names and joined in stored order, the same
 * text the grid renders and an export writes. A scalar left over from before a
 * single→multi toggle still takes the single-id branch.
 */
function buildSelectNameOrderExpr(
  jsonbExtract: string,
  jsonbValue: string,
  column: ColumnDefinition
): string {
  const options = column.options ?? []
  if (options.length === 0) return jsonbExtract
  const whens = options
    .map((o) => `WHEN '${o.id.replace(/'/g, "''")}' THEN '${o.name.replace(/'/g, "''")}'`)
    .join(' ')
  const singleExpr = `CASE ${jsonbExtract} ${whens} ELSE ${jsonbExtract} END`
  if (!column.multiple) return singleExpr

  const nameById = JSON.stringify(
    Object.fromEntries(new Map(options.map((o) => [o.id, o.name])))
  ).replace(/'/g, "''")
  return `CASE WHEN jsonb_typeof(${jsonbValue}) = 'array' THEN (
    SELECT string_agg(COALESCE('${nameById}'::jsonb ->> e.v, e.v), ', ' ORDER BY e.ord)
    FROM jsonb_array_elements_text(${jsonbValue}) WITH ORDINALITY AS e(v, ord)
  ) ELSE ${singleExpr} END`
}
