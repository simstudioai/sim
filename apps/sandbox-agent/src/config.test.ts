import { SANDBOX_AGENT_USER_DIRS_ENV } from '@sim/sandbox-agent-protocol'
import { describe, expect, it } from 'vitest'
import { readAgentConfig } from '@/config'

const TOKEN_ENV = { SIM_SANDBOX_AGENT_TOKEN_SHA256: 'a'.repeat(64) }

describe('readAgentConfig user directories', () => {
  it('reads a comma-separated list, dropping trailing slashes and duplicates', () => {
    const env = {
      ...TOKEN_ENV,
      [SANDBOX_AGENT_USER_DIRS_ENV]: '/tmp/sim/inputs/, /tmp/sim/outputs,/tmp/sim/inputs',
    }
    expect(readAgentConfig(env).userDirectories).toEqual(['/tmp/sim/inputs', '/tmp/sim/outputs'])
    expect(env).not.toHaveProperty(SANDBOX_AGENT_USER_DIRS_ENV)
  })

  it('treats an unset or blank value as no directories', () => {
    expect(readAgentConfig({ ...TOKEN_ENV }).userDirectories).toEqual([])
    expect(
      readAgentConfig({ ...TOKEN_ENV, [SANDBOX_AGENT_USER_DIRS_ENV]: '  ' }).userDirectories
    ).toEqual([])
  })

  it.each([
    ['a relative path', 'tmp/sim', 'must be absolute'],
    ['a ".." segment', '/tmp/sim/../etc', '".." segment'],
    ['a NUL byte', '/tmp/sim\0x', 'NUL byte'],
    ['an empty entry', '/tmp/sim,,/tmp/out', 'cannot be empty'],
  ])('refuses to start on %s', (_, value, message) => {
    expect(() => readAgentConfig({ ...TOKEN_ENV, [SANDBOX_AGENT_USER_DIRS_ENV]: value })).toThrow(
      message
    )
  })
})
