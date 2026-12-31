import { describe, expect, it } from 'vitest'
import { SpeakerTurnLog } from '@/main/meetings/speaker-turns'

const speaking = (...names: string[]) => ({ speaking: names, pair: null })

describe('SpeakerTurnLog', () => {
  it('turns looks into who was shown speaking from when until when', () => {
    const log = new SpeakerTurnLog()
    log.observe(0, speaking('Dana'))
    log.observe(500, speaking('Dana'))
    log.observe(1_000, speaking('Sam'))
    log.observe(1_500, speaking())
    expect(log.take(false)).toEqual([
      { kind: 'speaking', name: 'Dana', startMs: 0, endMs: 1_000 },
      { kind: 'speaking', name: 'Sam', startMs: 1_000, endMs: 1_500 },
    ])
    expect(log.take(false)).toEqual([])
  })

  it('ends what was open at the last look when looks stop for a while', () => {
    const log = new SpeakerTurnLog()
    log.observe(0, speaking('Dana'))
    log.observe(500, speaking('Dana'))
    log.observe(9_000, speaking('Dana'))
    log.observe(9_500, null)
    expect(log.take(false)).toEqual([
      { kind: 'speaking', name: 'Dana', startMs: 0, endMs: 500 },
      { kind: 'speaking', name: 'Dana', startMs: 9_000, endMs: 9_500 },
    ])
  })

  it('ends what is open at the last look on the final take, and sends long turns in parts', () => {
    const log = new SpeakerTurnLog()
    log.observe(0, { speaking: [], pair: ['Dana'] })
    for (let at = 500; at <= 70_000; at += 500) log.observe(at, { speaking: [], pair: ['Dana'] })
    expect(log.take(false)).toEqual([{ kind: 'roster', name: 'Dana', startMs: 0, endMs: 70_000 }])
    log.observe(70_500, { speaking: [], pair: ['Dana'] })
    expect(log.take(false)).toEqual([])
    expect(log.take(true)).toEqual([
      { kind: 'roster', name: 'Dana', startMs: 70_000, endMs: 70_500 },
    ])
    expect(log.take(true)).toEqual([])
  })

  it('sends names as Sim takes them, and none it would refuse', () => {
    const log = new SpeakerTurnLog()
    log.observe(0, speaking('  Da\u0000na  ', '   ', `${'x'.repeat(99)}😀`))
    log.observe(500, speaking())
    expect(log.take(false)).toEqual([
      { kind: 'speaking', name: 'Dana', startMs: 0, endMs: 500 },
      { kind: 'speaking', name: 'x'.repeat(99), startMs: 0, endMs: 500 },
    ])
  })

  it('ignores a look from before the last one, and turns of no length', () => {
    const log = new SpeakerTurnLog()
    log.observe(1_000, speaking('Dana'))
    log.observe(400, speaking('Sam'))
    log.observe(1_000, speaking())
    expect(log.take(true)).toEqual([])
  })
})
