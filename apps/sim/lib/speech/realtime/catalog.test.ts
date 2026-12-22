import { describe, expect, it } from 'vitest'
import { dictationSessionCost } from '@/lib/speech/realtime/catalog'

describe('dictationSessionCost', () => {
  it('bills ElevenLabs dictation exactly what it always cost, at any multiplier', () => {
    for (const multiplier of [1, 1.25, 2, 3]) {
      expect(dictationSessionCost(3, 'scribe_v2_realtime') * multiplier).toBe(
        0.008 * 3 * multiplier
      )
    }
  })
})
