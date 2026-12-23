import { createLoader, createSerializer, parseAsString } from 'nuqs/server'

/**
 * `q` is the connections search, written raw (consumers trim on read) and debounced on the way
 * to the URL, so a link carries it and the detail's back link returns to the filtered list.
 */
export const connectionsSearchParsers = {
  q: parseAsString.withDefault(''),
} as const

/** Search is a filter-like view change, not navigation: replace, and clear at the default. */
export const connectionsSearchUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const

export const integrationViewParsers = {
  integration: parseAsString,
  account: parseAsString,
  tools: parseAsString.withDefault(''),
} as const

export const serializeIntegrationView = createSerializer({
  ...connectionsSearchParsers,
  ...integrationViewParsers,
})

const integrationConnectionParams = {
  connectorType: parseAsString.withDefault(''),
  connectionMode: parseAsString.withDefault(''),
  optionId: parseAsString.withDefault(''),
  savedProviderId: parseAsString.withDefault(''),
  provider: parseAsString.withDefault(''),
  connectorId: parseAsString.withDefault(''),
  credentialId: parseAsString.withDefault(''),
}

export const loadIntegrationConnectionParams = createLoader(integrationConnectionParams)
