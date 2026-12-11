import { describe, expect, it } from 'vitest'
import { parseSetupArguments } from './arguments'

describe('parseSetupArguments', () => {
  it('accepts a public origin for the Compose wizard without its trailing slash', () => {
    expect(parseSetupArguments(['--url', 'https://sim.example.com/'])).toEqual({
      kind: 'wizard',
      quick: false,
      url: 'https://sim.example.com',
    })
    expect(parseSetupArguments(['--mode', 'compose', '--url=http://10.0.0.5:3000'])).toEqual({
      kind: 'wizard',
      quick: false,
      mode: 'compose',
      url: 'http://10.0.0.5:3000',
    })
  })

  it.each(['update', 'down', 'reset'] as const)('accepts --yes for %s', (command) => {
    expect(parseSetupArguments([command, '--yes'])).toEqual({
      kind: 'lifecycle',
      command,
      yes: true,
    })
  })

  it('rejects --yes for commands that never ask', () => {
    expect(() => parseSetupArguments(['stop', '--yes'])).toThrow('stop does not accept: --yes')
  })

  it('rejects an unknown add feature as a usage error', () => {
    expect(() => parseSetupArguments(['add', 'emial'])).toThrow(
      expect.objectContaining({
        name: 'SetupArgumentError',
        message: expect.stringContaining('Unknown feature "emial"'),
      })
    )
  })

  it.each([
    [['--url', 'sim.example.com'], 'is not a URL'],
    [['--url', 'ftp://sim.example.com'], 'must use http or https'],
    [['--url', 'https://sim.example.com/app'], 'must be an origin with no path'],
    [['--url', 'https://user:pass@sim.example.com'], 'must not contain credentials'],
    [['--mode', 'dev', '--url', 'https://sim.example.com'], 'applies only to --mode compose'],
  ])('rejects wizard --url %j', (args, message) => {
    expect(() => parseSetupArguments(args)).toThrow(message)
  })

  it('rejects unknown and duplicate wizard options', () => {
    expect(() => parseSetupArguments(['--quik'])).toThrow('Unknown setup option: --quik')
    expect(() => parseSetupArguments(['--quick', '--quick'])).toThrow(
      '--quick may only be provided once'
    )
    expect(() => parseSetupArguments(['--mode', 'production'])).toThrow(
      'expected compose, dev, or k8s'
    )
  })

  it('validates add operands before loading configuration', () => {
    expect(parseSetupArguments(['add', 'email'])).toEqual({
      kind: 'add',
      feature: 'email',
      args: [],
    })
    expect(parseSetupArguments(['add', 'integration', 'slack'])).toEqual({
      kind: 'add',
      feature: 'integration',
      args: ['slack'],
    })
    expect(() => parseSetupArguments(['add'])).toThrow('add requires a feature')
    expect(() => parseSetupArguments(['add', 'integration'])).toThrow(
      'requires exactly one integration slug'
    )
    expect(() => parseSetupArguments(['add', 'email', 'extra'])).toThrow(
      'add email does not accept: extra'
    )
  })
})
