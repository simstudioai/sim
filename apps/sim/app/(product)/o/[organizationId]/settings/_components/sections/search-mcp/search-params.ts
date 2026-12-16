import { parseAsString } from 'nuqs/server'

/**
 * The app whose setup the page shows, so a link can open straight to Cursor's instructions. A value
 * the organization's policy leaves out falls back to the first app it allows.
 */
export const searchMcpParsers = {
  client: parseAsString.withDefault('claude'),
}

export const searchMcpUrlKeys = { history: 'replace', clearOnDefault: true } as const
