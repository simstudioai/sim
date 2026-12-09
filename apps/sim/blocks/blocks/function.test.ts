import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { CodeLanguage } from '@/lib/execution/languages'
import { FunctionBlock } from '@/blocks/blocks/function'

afterEach(resetEnvFlagsMock)

function languageIds(): string[] {
  const options = FunctionBlock.subBlocks.find((subBlock) => subBlock.id === 'language')?.options
  if (typeof options !== 'function') throw new Error('language options are static')
  return options().map((option) => option.id)
}

describe('Function language options', () => {
  it('offers Shell when a remote provider is ready, without the custom-Sandbox entitlement', () => {
    setEnvFlags({ isRemoteSandboxEnabled: true, isSandboxesEnabled: false })

    expect(languageIds()).toContain(CodeLanguage.Shell)
  })

  it('hides Shell when no remote provider is ready, even with the entitlement', () => {
    setEnvFlags({ isRemoteSandboxEnabled: false, isSandboxesEnabled: true })

    expect(languageIds()).not.toContain(CodeLanguage.Shell)
  })
})
