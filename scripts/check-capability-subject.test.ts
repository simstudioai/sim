import { describe, expect, it } from 'vitest'
import { auditMiddlewareExport, auditSource } from './check-capability-subject'

const ROUTE = 'apps/sim/app/api/v1/tables/route.ts'
const MIDDLEWARE = 'apps/sim/app/api/v1/middleware.ts'

describe('assertion B — a v1 route may not decide a capability for itself', () => {
  /**
   * The user-global resolver falls back to the organization's default group, so a
   * route reaching for it can ask about `rateLimit.userId`, the key's creator.
   */
  it('reports a route that imports the user-global resolver directly', () => {
    const { findings } = auditSource(
      ROUTE,
      "import { isCapabilityWithheldForUser } from '@/lib/permission-groups/user-scope.server'\n"
    )

    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('user-scope.server')
  })

  it('allows the middleware itself, which is where the decision belongs', () => {
    const { findings } = auditSource(
      MIDDLEWARE,
      "import { isCapabilityWithheldForUser } from '@/lib/permission-groups/user-scope.server'\n"
    )

    expect(findings).toEqual([])
  })
})

describe('assertion C — the subject came from capabilityGovernedSubject', () => {
  it('reports the key creator read straight off the rate-limit result', () => {
    const { findings, sinks } = auditSource(
      MIDDLEWARE,
      "await isWorkspaceCapabilityWithheld(authenticatedPerson(rateLimit.userId), workspaceId, 'personal_api_key.use')\n"
    )

    expect(sinks).toBe(0)
    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('rateLimit.userId')
  })
})

describe('assertion C — the two renames that made it a no-op', () => {
  /**
   * The alias leaves the sink's own name on the import line and nowhere else,
   * so the audit read a file full of ungoverned calls as a file with none.
   */
  it('follows an import alias to the call it renamed', () => {
    const { findings, sinks } = auditSource(
      MIDDLEWARE,
      [
        "import { assertWorkspaceCapability as assertCap } from '@/lib/permission-groups/capability-assertions'",
        "await assertCap(authenticatedPerson(rateLimit.userId), workspaceId, 'tables.use')",
      ].join('\n')
    )

    expect(sinks).toBe(0)
    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('rateLimit.userId')
  })

  it('refuses a route that declares the governed-subject name for itself', () => {
    const { findings } = auditSource(
      'apps/sim/app/api/v1/logs/route.ts',
      [
        'function capabilityGovernedSubject(rateLimit) { return authenticatedPerson(rateLimit.userId) }',
        "await isWorkspaceCapabilityWithheld(capabilityGovernedSubject(rateLimit), ws, 'tables.use')",
      ].join('\n')
    )

    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('shadowing')
  })
})

describe('assertion A — the name the audit is written in terms of', () => {
  it('reports a middleware that no longer exports it', () => {
    expect(auditMiddlewareExport('export function someOtherName() {}')).toHaveLength(1)
  })
})

describe('assertion C — nothing is applied to the governed subject', () => {
  const FILLED =
    'capabilityGovernedSubject(rateLimit).userId ? person : authenticatedPerson(rateLimit.userId)'

  it.each([
    ['inline', `await isWorkspaceCapabilityWithheld(${FILLED}, workspaceId, 'tables.use')`, 1],
    [
      'through a local',
      `const subject = ${FILLED}\nawait isWorkspaceCapabilityWithheld(subject, ws, 'tables.use')`,
      2,
    ],
    [
      'with a nullish fallback',
      "await isWorkspaceCapabilityWithheld(capabilityGovernedSubject(rateLimit) ?? creator, ws, 'tables.use')",
      1,
    ],
    [
      'after a parenthesis inside a string',
      "await isWorkspaceCapabilityWithheld(capabilityGovernedSubject({ ...r, error: '(' }).isActing && governed || authenticatedPerson(r.userId.replace(')', '')), ws, 'tables.use')",
      1,
    ],
    [
      'through a local, after a parenthesis inside a string',
      "const subject = capabilityGovernedSubject({ ...r, error: '(' }).isActing && governed || authenticatedPerson(r.userId.replace(')', ''))\nawait isWorkspaceCapabilityWithheld(subject, ws, 'tables.use')",
      1,
    ],
  ])('reports the key creator filled in %s, and does not count it', (_form, source, expected) => {
    const { findings, sinks } = auditSource(ROUTE, source)

    expect(sinks).toBe(0)
    expect(findings).toHaveLength(expected)
  })

  it('counts the governed call, whatever its own arguments hold', () => {
    const { findings, sinks } = auditSource(
      ROUTE,
      "await isWorkspaceCapabilityWithheld(capabilityGovernedSubject(rateLimit ?? auth), workspaceId, 'tables.use')\n"
    )

    expect(findings).toEqual([])
    expect(sinks).toBe(1)
  })
})

it('reads the subject of an organization lookup, not its organization id', () => {
  const { sinks } = auditSource(
    MIDDLEWARE,
    'await getUserPermissionConfigForOrganization(organizationId, capabilityGovernedSubject(rateLimit))'
  )

  expect(sinks).toBe(1)
})
