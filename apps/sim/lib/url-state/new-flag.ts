import { createParser } from 'nuqs/server'

/**
 * The `new` flag a create action puts on the page it opens (a new file's editor, a new table's
 * rename). Serializes as `?new=1` and also reads `true`, so links made either way keep working.
 */
export const parseAsNewFlag = createParser<boolean>({
  parse(value) {
    return value === '1' || value === 'true'
  },
  serialize(value) {
    return value ? '1' : ''
  },
})
