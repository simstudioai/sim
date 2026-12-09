import { describe, expect, it } from 'vitest'
import {
  buildSdpChangeEntity,
  buildSdpProblemEntity,
  buildSdpSolutionEntity,
} from '@/tools/manageengine_sdp/entity-builders'
import { toSdpDateTime } from '@/tools/manageengine_sdp/utils'

const BASE = { accessToken: 't' }

describe('buildSdpProblemEntity', () => {
  it('omits every untouched field so an edit never clears one', () => {
    expect(buildSdpProblemEntity({ ...BASE, status: 'Closed' })).toEqual({
      status: { name: 'Closed' },
    })
  })
})

describe('buildSdpChangeEntity', () => {
  it('converts a scheduled time to the epoch-millisecond value object', () => {
    expect(
      buildSdpChangeEntity({ ...BASE, scheduledStartTime: '2026-09-03T12:00:00.000Z' })
    ).toEqual({ scheduled_start_time: { value: '1788436800000' } })
  })

  it('keeps emergency:false, which downgrades an emergency change', () => {
    expect(buildSdpChangeEntity({ ...BASE, emergency: false })).toEqual({ emergency: false })
  })
})

describe('buildSdpSolutionEntity', () => {
  it('sends the topic as a lookup and keeps is_public:false', () => {
    expect(
      buildSdpSolutionEntity({ ...BASE, title: 'Reset VPN', topic: 'Networking', isPublic: false })
    ).toEqual({
      title: 'Reset VPN',
      topic: { name: 'Networking' },
      is_public: false,
    })
  })
})

describe('toSdpDateTime', () => {
  it('passes epoch milliseconds through unchanged', () => {
    expect(toSdpDateTime('1478758440000', 'Scheduled start')).toEqual({ value: '1478758440000' })
    expect(toSdpDateTime(1478758440000, 'Scheduled start')).toEqual({ value: '1478758440000' })
  })

  it('converts an ISO 8601 timestamp', () => {
    expect(toSdpDateTime('2016-11-10T06:14:00.000Z', 'Scheduled start')).toEqual({
      value: '1478758440000',
    })
  })

  it('throws on an unparseable value rather than silently scheduling nothing', () => {
    expect(() => toSdpDateTime('next tuesday', 'Scheduled start')).toThrow(/Scheduled start/)
  })
})
