import type { IconName } from '@sim/emcn/icon'

/**
 * The mathematical notation each filter operator leads its row with, across the table filter's and
 * the knowledge base's operator names.
 */
const OPERATOR_GLYPHS: Readonly<Record<string, IconName>> = {
  eq: 'equals',
  ne: 'not-equals',
  neq: 'not-equals',
  gt: 'greater-than',
  gte: 'greater-or-equal',
  lt: 'less-than',
  lte: 'less-or-equal',
  contains: 'contains',
  ncontains: 'not-contains',
  not_contains: 'not-contains',
  startsWith: 'prefix',
  starts_with: 'prefix',
  endsWith: 'suffix',
  ends_with: 'suffix',
  in: 'element-of',
  nin: 'not-element-of',
  isEmpty: 'empty-set',
  isNotEmpty: 'exists',
  between: 'interval',
}

/** An operator's mark in a filter's picker: its notation, such as ≥ or ∌, or a filter's otherwise. */
export function operatorGlyph(operator: string): IconName {
  return OPERATOR_GLYPHS[operator] ?? 'filter'
}
