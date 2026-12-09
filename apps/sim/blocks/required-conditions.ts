/** The `model` value a condition matches when no model is chosen. */
export const NO_MODEL_SELECTED = '__no_model_selected__'

/**
 * A `required` condition result meaning "required wherever the field shows": true once a model is
 * chosen, decided without reading the block's values. The public catalog publishes the field's
 * visibility condition for it, as it does for `required: true`. Kept in its own module so the
 * catalog projection can read it without loading the block utilities.
 */
export const REQUIRED_WHERE_SHOWN = Object.freeze({
  field: 'model',
  value: NO_MODEL_SELECTED,
  not: true,
})

/** Whether `required` is {@link REQUIRED_WHERE_SHOWN}, compared by value so a copy still counts. */
export function isRequiredWhereShown(required: unknown): boolean {
  if (typeof required !== 'object' || required === null) return false
  const clause = required as Record<string, unknown>
  return (
    Object.keys(clause).length === 3 &&
    clause.field === REQUIRED_WHERE_SHOWN.field &&
    clause.value === REQUIRED_WHERE_SHOWN.value &&
    clause.not === true
  )
}
