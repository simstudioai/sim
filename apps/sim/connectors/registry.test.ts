import { describe, expect, it } from 'vitest'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import { CONNECTOR_REGISTRY } from '@/connectors/registry.server'

/**
 * Client surfaces list connectors from `CONNECTOR_META_REGISTRY` and the sync engine runs them
 * from `CONNECTOR_REGISTRY`, both by key, and stored connectors persist the config `id`. A
 * connector registered in only one map is listed but cannot sync, or syncs but is never offered;
 * a key that differs from its `id` resolves a stored connector to nothing.
 */
describe('connector registries', () => {
  it('register the same connectors in the runtime and metadata maps', () => {
    expect(Object.keys(CONNECTOR_META_REGISTRY).sort()).toEqual(
      Object.keys(CONNECTOR_REGISTRY).sort()
    )
  })

  it('key every connector by its config id', () => {
    const mismatched = [
      ...Object.entries(CONNECTOR_REGISTRY).map(([key, config]) => ['runtime', key, config.id]),
      ...Object.entries(CONNECTOR_META_REGISTRY).map(([key, meta]) => ['meta', key, meta.id]),
    ]
      .filter(([, key, id]) => key !== id)
      .map(([map, key, id]) => `${map} registry key "${key}" holds id "${id}"`)
    expect(mismatched).toEqual([])
  })
})
