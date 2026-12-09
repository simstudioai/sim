import { describe, expect, it } from 'vitest'
import { MAX_CALL_CHAIN_DEPTH, validateCallChain } from '@/lib/execution/call-chain'

describe('call-chain', () => {
  describe('validateCallChain', () => {
    it('allows legitimate self-recursion', () => {
      expect(validateCallChain(['wf-a', 'wf-a', 'wf-a'])).toBeNull()
    })

    it('returns depth error when chain is at max depth', () => {
      const chain = Array.from({ length: MAX_CALL_CHAIN_DEPTH }, (_, i) => `wf-${i}`)
      const error = validateCallChain(chain)
      expect(error).toContain(
        `Maximum workflow call chain depth (${MAX_CALL_CHAIN_DEPTH}) exceeded`
      )
    })

    it('allows chain just under max depth', () => {
      const chain = Array.from({ length: MAX_CALL_CHAIN_DEPTH - 1 }, (_, i) => `wf-${i}`)
      expect(validateCallChain(chain)).toBeNull()
    })
  })
})
