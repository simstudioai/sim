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
