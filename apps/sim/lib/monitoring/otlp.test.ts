/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isTelemetryDisabled } from '@/lib/monitoring/otlp'

describe('isTelemetryDisabled', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each(['1', 'true', 'TRUE', 'yes'])(
    'turns telemetry off for NEXT_TELEMETRY_DISABLED=%s',
    (value) => {
      vi.stubEnv('NEXT_TELEMETRY_DISABLED', value)
      expect(isTelemetryDisabled()).toBe(true)
    }
  )

  it.each(['0', 'false', ''])('leaves telemetry on for NEXT_TELEMETRY_DISABLED=%j', (value) => {
    vi.stubEnv('NEXT_TELEMETRY_DISABLED', value)
    expect(isTelemetryDisabled()).toBe(false)
  })
})
