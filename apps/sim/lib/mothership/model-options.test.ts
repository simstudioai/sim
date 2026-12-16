/** @vitest-environment node */
import { describe, expect, it } from 'vitest'
import { resolveMothershipModelSettings } from '@/lib/mothership/model-options'

describe('Plan model defaults', () => {
  it('preserves an explicit Plan comparison choice when model selection is enabled', () => {
    const chosen = {
      effort: 'xhigh' as const,
      modelSelection: { model: 'gpt-6-astra' as const, fastMode: false },
    }
    expect(resolveMothershipModelSettings(chosen, true, true)).toEqual(chosen)
    expect(resolveMothershipModelSettings(chosen, false, true).modelSelection?.model).toBe(
      'claude-opus-5-5'
    )
  })
})
