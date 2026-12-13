import { describe, expect, it } from 'vitest'
import { supabaseBaseUrl } from '@/tools/supabase/utils'

describe('supabaseBaseUrl', () => {
  it.concurrent('should return the correct URL for a valid project ID', () => {
    const url = supabaseBaseUrl('jdrkgepadsdopsntdlom')
    expect(url).toBe('https://jdrkgepadsdopsntdlom.supabase.co')
  })

  it.concurrent('should throw on fragment injection attempt', () => {
    expect(() => supabaseBaseUrl('evil#attacker.com')).toThrow()
  })

  it.concurrent('should throw on path traversal', () => {
    expect(() => supabaseBaseUrl('evil/../../etc')).toThrow()
  })

  it.concurrent('should throw on authority injection', () => {
    expect(() => supabaseBaseUrl('evil@attacker.com')).toThrow()
  })
})
