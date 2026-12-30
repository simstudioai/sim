import { createLoader, createSerializer, parseAsString } from 'nuqs/server'
import { ALL_CATEGORY } from '@/app/workspace/[workspaceId]/integrations/search-params'

/**
 * `search` is the connections search, written raw (consumers trim on read) and debounced on the way
 * to the URL; `category` is the category filter, an `IntegrationType` or `All`. Links carry
 * both, so the detail's back link returns to the filtered list.
 */
export const connectionsSearchParsers = {
  search: parseAsString.withDefault(''),
  category: parseAsString.withDefault(ALL_CATEGORY),
} as const

/** Search and filter are view changes, not navigation: replace, and clear at the default. */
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
