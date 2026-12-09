import { describe, expect, it } from 'vitest'
import {
  type MothershipStreamV1ReplayEndEnvelope,
  MothershipStreamV1ReplayEndKind,
  MothershipStreamV1RunKind,
} from '@/lib/mothership/generated/mothership-stream-v1'
import {
  isContractStreamEventEnvelope,
  parsePersistedStreamEventEnvelope,
  parsePersistedStreamEventEnvelopeJson,
} from './contract'

const BASE_ENVELOPE = {
  v: 1 as const,
  seq: 1,
  ts: '2026-04-11T00:00:00.000Z',
  stream: {
    streamId: 'stream-1',
    cursor: '1',
  },
  trace: {
    requestId: 'req-1',
  },
}

describe('stream session contract parser', () => {
  it('accepts every run kind the generated contract names', () => {
    // A hand-kept kind list rejected steering_applied and then task_armed the day each
    // shipped; an unknown-but-contracted kind is fatal to the live turn.
    for (const kind of Object.values(MothershipStreamV1RunKind)) {
      const event = {
        ...BASE_ENVELOPE,
        type: 'run' as const,
        payload: { kind, taskId: 't', taskKind: 'timer', target: {}, note: 'n' },
      }
      expect(isContractStreamEventEnvelope(event)).toBe(true)
    }
  })

  it('rejects the replay-end control frame as a live stream event', () => {
    // D121.
    const event: MothershipStreamV1ReplayEndEnvelope = {
      ...BASE_ENVELOPE,
      type: 'run',
      payload: { kind: MothershipStreamV1ReplayEndKind, reason: 'stalled', textLength: 6 },
    }
    expect(isContractStreamEventEnvelope(event)).toBe(false)
    expect(parsePersistedStreamEventEnvelope(event).ok).toBe(false)
  })

  it.each(['run', 'complete'])('validates activity acknowledgement on %s boundaries', (type) => {
    const payload = type === 'run' ? { kind: 'checkpoint_pause' } : { status: 'complete' }
    const event = {
      ...BASE_ENVELOPE,
      type,
      payload: { ...payload, activityReceipt: { emitterId: 'owner', sequence: 12 } },
    }
    expect(parsePersistedStreamEventEnvelope(event)).toEqual({ ok: true, event })
    for (const activityReceipt of [
      null,
      {},
      { emitterId: '', sequence: 1 },
      { emitterId: 'x'.repeat(129), sequence: 1 },
      { emitterId: 'owner', sequence: -1 },
      { emitterId: 'owner', sequence: 1.5 },
      { emitterId: 'owner', sequence: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      expect(
        parsePersistedStreamEventEnvelope({ ...event, payload: { ...payload, activityReceipt } }).ok
      ).toBe(false)
    }
  })

  it('rejects a resource event whose id names nothing', () => {
    for (const id of ['', '   ']) {
      const event = {
        ...BASE_ENVELOPE,
        type: 'resource' as const,
        payload: { op: 'upsert' as const, resource: { id, type: 'file', title: 'test.md' } },
      }

      expect(isContractStreamEventEnvelope(event)).toBe(false)
      expect(parsePersistedStreamEventEnvelope(event).ok).toBe(false)
    }
  })

  it('reports invalid JSON separately from schema failures', () => {
    const parsed = parsePersistedStreamEventEnvelopeJson('{')

    expect(parsed.ok).toBe(false)
    if (parsed.ok) {
      throw new Error('expected invalid json result')
    }
    expect(parsed.reason).toBe('invalid_json')
  })
})
