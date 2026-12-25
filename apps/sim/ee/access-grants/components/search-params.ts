import { createParser, createSerializer } from 'nuqs/server'

/** The `grant` value that opens the editor for a new grant. */
export const NEW_GRANT = 'new'

function boundedString(maxLength: number) {
  return createParser({
    parse: (value) => (value.length > 0 && value.length <= maxLength ? value : null),
    serialize: String,
  })
}

/**
 * The Grants page's views, each a destination worth a link. All are nullable: no grant, person or
 * item selected is the list, so none has a default.
 */
export const accessGrantsSearchParams = {
  grant: boundedString(128),
  'access-user': boundedString(128),
  'access-item': boundedString(1024),
  'access-workspace': boundedString(128),
} as const

/** Links to a view of the Grants page from elsewhere. */
export const serializeAccessGrants = createSerializer(accessGrantsSearchParams)

/** Opening a grant or an access view belongs in history; closing it replaces. */
export const accessGrantsUrlOptions = { history: 'push' } as const
