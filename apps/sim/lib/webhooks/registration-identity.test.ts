import { describe, expect, it } from 'vitest'
import {
  fingerprintDesiredWebhookRegistration,
  normalizeWebhookRegistrationPath,
} from '@/lib/webhooks/registration-identity'

function permutations<T>(values: readonly T[]): T[][] {
  if (values.length <= 1) return [[...values]]

  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map((rest) => [
      value,
      ...rest,
    ])
  )
}

const BASE_IDENTITY = {
  provider: 'example',
  path: 'events/incoming',
  routingKey: 'tenant-1',
} as const

describe('fingerprintDesiredWebhookRegistration', () => {
  it('is invariant across deep object key orderings', () => {
    const outerEntries = [
      ['enabled', false],
      ['filter', { zeta: 0, alpha: '', nested: { second: null, first: 'value' } }],
      ['topics', [{ beta: 2, alpha: 1 }, 'created']],
    ] as const
    const nestedEntries = [
      ['zeta', 0],
      ['alpha', ''],
      ['nested', { second: null, first: 'value' }],
    ] as const

    const fingerprints = new Set<string>()
    for (const outerOrder of permutations(outerEntries)) {
      for (const nestedOrder of permutations(nestedEntries)) {
        const desiredConfig = Object.fromEntries(outerOrder) as Record<string, unknown>
        desiredConfig.filter = Object.fromEntries(nestedOrder)
        fingerprints.add(
          fingerprintDesiredWebhookRegistration({ ...BASE_IDENTITY, desiredConfig }).value
        )
      }
    }

    expect(fingerprints.size).toBe(1)
  })

  it('preserves null, false, zero, empty, undefined, and missing distinctions', () => {
    const variants: ReadonlyArray<Record<string, unknown>> = [
      { value: null },
      { value: false },
      { value: 0 },
      { value: '' },
      { value: {} },
      { value: [] },
      { value: undefined },
      {},
    ]

    const fingerprints = variants.map(
      (desiredConfig) =>
        fingerprintDesiredWebhookRegistration({ ...BASE_IDENTITY, desiredConfig }).value
    )

    expect(new Set(fingerprints).size).toBe(variants.length)
  })

  it('normalizes equivalent callback paths without collapsing null and empty paths', () => {
    const desiredConfig = { eventType: 'created' }
    const canonical = fingerprintDesiredWebhookRegistration({
      ...BASE_IDENTITY,
      path: 'events/incoming',
      desiredConfig,
    }).value

    expect(
      fingerprintDesiredWebhookRegistration({
        ...BASE_IDENTITY,
        path: ' /events/incoming/ ',
        desiredConfig,
      }).value
    ).toBe(canonical)
    expect(normalizeWebhookRegistrationPath(null)).toBeNull()
    expect(normalizeWebhookRegistrationPath(' / ')).toBe('')
    expect(
      fingerprintDesiredWebhookRegistration({ ...BASE_IDENTITY, path: null, desiredConfig }).value
    ).not.toBe(
      fingerprintDesiredWebhookRegistration({ ...BASE_IDENTITY, path: '', desiredConfig }).value
    )
  })

  it('rejects cyclic desired config instead of emitting an unstable fingerprint', () => {
    const desiredConfig: Record<string, unknown> = {}
    desiredConfig.self = desiredConfig

    expect(
      () => fingerprintDesiredWebhookRegistration({ ...BASE_IDENTITY, desiredConfig }).value
    ).toThrow('cannot contain cycles')
  })
})
