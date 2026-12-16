/** @vitest-environment node */
import { inputValidationMock } from '@sim/testing/mocks/input-validation.mock'
import { describe, expect, it, vi } from 'vitest'
import { defineOracleEpmRouteSpace, type OracleEpmEndpoint } from '@/lib/internal/oracle-epm'
import { getOracleEpmEndpoint } from '@/lib/internal/oracle-epm/endpoint'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

const routes = defineOracleEpmRouteSpace({
  context: ['Synthetic', 'rest'],
  allowedVersions: ['v3', 'V1'],
})

describe('Oracle EPM endpoints', () => {
  it('rejects versions with the wrong case and dangerous headers', () => {
    expect(() =>
      routes.defineEndpoint({
        method: 'GET',
        version: 'v1',
        path: [],
        body: 'none',
        response: 'json',
        timeoutMs: 1_000,
        maxResponseBytes: 100,
      })
    ).toThrow('version')
    expect(() =>
      routes.defineEndpoint({
        method: 'GET',
        version: 'v3',
        path: [],
        headers: { raw: { name: 'Authorization', maxBytes: 10 } },
        body: 'none',
        response: 'json',
        timeoutMs: 1_000,
        maxResponseBytes: 100,
      })
    ).toThrow('header')

    for (const correlationHeader of ['Authorization', 'Set-Cookie', 'WWW-Authenticate']) {
      expect(() =>
        routes.defineEndpoint({
          method: 'GET',
          version: 'v3',
          path: [],
          body: 'none',
          response: 'json',
          timeoutMs: 1_000,
          maxResponseBytes: 100,
          errors: { correlationHeaders: [correlationHeader] },
        })
      ).toThrow('error policy')
    }
  })

  it('requires bounded request bodies and safe retry policies', () => {
    expect(() =>
      routes.defineEndpoint({
        method: 'POST',
        version: 'v3',
        path: [],
        body: 'json',
        response: 'json',
        timeoutMs: 1_000,
        maxResponseBytes: 100,
      })
    ).toThrow('request limit')
    expect(() =>
      routes.defineEndpoint({
        method: 'POST',
        version: 'v3',
        path: [],
        body: 'json',
        maxRequestBytes: 100,
        response: 'json',
        timeoutMs: 1_000,
        maxResponseBytes: 100,
        retry: { maxAttempts: 2, statuses: [503], initialDelayMs: 1, maxDelayMs: 2 },
      })
    ).toThrow('retry policy')
    expect(() =>
      routes.defineEndpoint({
        method: 'PUT',
        version: 'v3',
        path: [],
        body: 'json',
        maxRequestBytes: 100,
        response: 'json',
        timeoutMs: 1_000,
        maxResponseBytes: 100,
        retry: { maxAttempts: 2, statuses: [503], initialDelayMs: 1, maxDelayMs: 2 },
      })
    ).toThrow('retry policy')
    expect(() =>
      routes.defineEndpoint({
        method: 'GET',
        version: 'v3',
        path: [],
        body: 'none',
        response: 'json',
        timeoutMs: 1_000,
        maxResponseBytes: 100,
        retry: { maxAttempts: 3, statuses: [503], initialDelayMs: 1, maxDelayMs: 2 },
      })
    ).toThrow('retry policy')
  })

  it('rejects forged endpoints', () => {
    expect(() => getOracleEpmEndpoint({} as OracleEpmEndpoint)).toThrow('not a valid declaration')
  })
})
