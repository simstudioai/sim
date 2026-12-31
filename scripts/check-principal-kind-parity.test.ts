import { describe, expect, it } from 'vitest'
import { auditSource } from './check-principal-kind-parity'

const FILE = 'apps/sim/lib/things/application/operations.ts'

describe('principal policy parsing', () => {
  it('resolves frozen policies while refusing arbitrary factory calls', () => {
    expect(
      auditSource(
        FILE,
        `
      const USER_KINDS = Object.freeze(['personal_api_key', 'oauth_access_token'] as const)
      const operation = { principalKinds: Object.freeze([...USER_KINDS]) }
    `
      )
    ).toEqual({ findings: [], pairs: 1 })
    expect(
      auditSource(FILE, 'const operation = { principalKinds: getKinds() }').findings
    ).toHaveLength(1)
  })

  it.each([
    ["['session', 'personal_api_key']", 'oauth_access_token'],
    ["['oauth_access_token']", 'personal_api_key'],
  ])('reports a missing paired kind in %s', (kinds, missing) => {
    const { findings } = auditSource(
      FILE,
      `const KINDS = ${kinds}; const op = { principalKinds: KINDS }`
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ file: FILE, line: 1 })
    expect(findings[0].message).toContain(`without '${missing}'`)
  })

  it.each(['EXTERNAL_KINDS', "['session', ...EXTERNAL_KINDS]"])(
    'fails closed for an unresolved policy %s',
    (kinds) => {
      const { findings } = auditSource(FILE, `const op = { principalKinds: ${kinds} }`)
      expect(findings).toHaveLength(1)
      expect(findings[0].message).toContain('Cannot resolve principalKinds')
    }
  )

  it('checks each branch of a conditional policy as its own policy', () => {
    expect(
      auditSource(
        FILE,
        `
      const DIRECT = ['session', 'personal_api_key', 'oauth_access_token'] as const
      const op = (review: boolean) => ({
        principalKinds: [...DIRECT, ...(review ? (['organization_api_key'] as const) : [])],
      })
    `
      )
    ).toEqual({ findings: [], pairs: 1 })
    const { findings } = auditSource(
      FILE,
      `const op = (r: boolean) => ({ principalKinds: r ? ['personal_api_key', 'oauth_access_token'] : ['personal_api_key'] })`
    )
    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain("without 'oauth_access_token'")
  })

  it('reads a shorthand policy and fails closed when it is not a local constant', () => {
    expect(
      auditSource(
        FILE,
        "const principalKinds = ['personal_api_key']; const op = { principalKinds }"
      ).findings[0].message
    ).toContain("without 'oauth_access_token'")
    expect(
      auditSource(FILE, 'const op = (principalKinds: string[]) => ({ principalKinds })').findings[0]
        .message
    ).toContain('Cannot resolve principalKinds')
  })

  it.each([
    [
      'a parameter shadowing a constant',
      `const principalKinds = ['personal_api_key', 'oauth_access_token']
      function f(principalKinds: string[]) { return { principalKinds } }`,
    ],
    [
      'an inner constant shadowed by a later outer one',
      `function f() { const K = ['personal_api_key']; return { principalKinds: K } }
      const K = ['personal_api_key', 'oauth_access_token']`,
    ],
    [
      'a reassigned let',
      `let K = ['personal_api_key', 'oauth_access_token']
      K = ['personal_api_key']
      const op = { principalKinds: K }`,
    ],
  ])('fails closed on %s', (_case, source) => {
    const { findings } = auditSource(FILE, source)
    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('Cannot resolve principalKinds')
  })

  it('bounds conditional expansion and reports each finding once', () => {
    const policy = (spreads: number) =>
      `const op = (c: boolean) => ({ principalKinds: ['personal_api_key', 'oauth_access_token'${", ...(c ? ['session'] : [])".repeat(spreads)}] })`
    expect(auditSource(FILE, policy(6)).findings).toEqual([])
    const capped = auditSource(FILE, policy(7)).findings
    expect(capped).toHaveLength(1)
    expect(capped[0].message).toContain('more than 64 branch combinations')
    expect(
      auditSource(
        FILE,
        "const op = (a: boolean, b: boolean) => ({ principalKinds: ['personal_api_key', ...(a ? ['session'] : []), ...(b ? ['delegated'] : [])] })"
      ).findings
    ).toHaveLength(1)
  })

  it('checks class field policies', () => {
    expect(
      auditSource(FILE, "class Op { principalKinds = ['oauth_access_token'] }").findings[0].message
    ).toContain("without 'personal_api_key'")
  })
})
