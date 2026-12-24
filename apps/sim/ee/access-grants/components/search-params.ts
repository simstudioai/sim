import { createParser } from 'nuqs/server'

/** The `grant` URL key: the open grant's id. */
export const GRANT_ID_PARAM = 'grant'

/** The URL key of the new-grant editor. */
export const CREATE_GRANT_PARAM = 'create-grant'

/** The legacy `grant` value that opened the editor for a new grant; old links still use it. */
export const NEW_GRANT = 'new'

function boundedString(maxLength: number) {
  return createParser({
    parse: (value) => (value.length > 0 && value.length <= maxLength ? value : null),
    serialize: String,
  })
}

/**
 * The Grants page's access views, each a destination worth a link. All are nullable: no person or
 * item selected is the list, so none has a default. The open grant is a settings sub-view under
 * {@link GRANT_ID_PARAM}.
 */
export const accessGrantsSearchParams = {
  'access-user': boundedString(128),
  'access-item': boundedString(1024),
  'access-workspace': boundedString(128),
} as const

/** Opening a grant or an access view belongs in history; closing it replaces. */
export const accessGrantsUrlOptions = { history: 'push' } as const
