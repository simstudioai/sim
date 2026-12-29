import { describe, expect, it } from 'vitest'
import { auditLiveness, auditSource } from './check-run-person-claims'

const ROUTE = 'apps/sim/app/api/v2/workflows/[id]/execute/route.ts'
const CHAT_ROUTE = 'apps/sim/app/api/chat/[identifier]/route.ts'

describe('who may mint a claim', () => {
  it('reports an API route that mints a chat claim from its request', () => {
    const findings = auditSource(ROUTE, 'personClaim: chatSsoClaim(body.userId)')
    expect(findings).toHaveLength(2)
  })

  it('reports an import alias, which still names the constructor', () => {
    const findings = auditSource(
      ROUTE,
      "import { slackAskClaim as claim } from '@/lib/internal/principals/run-person-claim'"
    )
    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('slackAskClaim')
  })

  it('reports the chat route minting a Slack claim, which is not its own', () => {
    const findings = auditSource(CHAT_ROUTE, 'personClaim: slackAskClaim(ask)')
    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('slackAskClaim')
  })

  it('allows the chat route its own constructor', () => {
    expect(
      auditSource(CHAT_ROUTE, 'personClaim: chatSsoClaim(authResult.authenticatedUserId)')
    ).toEqual([])
  })

  it.each([
    "personClaim: { proof: 'chat_sso', userId: input.userId }",
    "personClaim: { proof: 'slack_ask', ask: body.ask }",
    "personClaim: { 'proof': 'chat_sso', userId: input.userId }",
    'personClaim: { "proof": "slack_ask", ask: body.ask }',
    "personClaim: {\n  proof:\n    'slack_ask',\n  ask: body.ask,\n}",
  ])('reports a claim built by hand, which skips the constructors: %s', (source) => {
    const findings = auditSource('apps/sim/lib/workflows/executor/execution-core.ts', source)
    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('by hand')
  })
})

it.each(['personClaim', 'slackAsk', 'chatVisitorUserId'])(
  'reports %s set outside the carriers, since the resolver reads it as a claim',
  (field) => {
    const findings = auditSource(ROUTE, `${field}: body.value`)
    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain(field)
  }
)

describe('liveness', () => {
  it('reports a constructor the claim module no longer exports', () => {
    const findings = auditLiveness((file) =>
      file.endsWith('run-person-claim.ts')
        ? 'export function slackAskClaim(ask) {}'
        : 'personClaim: slackAskClaim(ask) ?? chatSsoClaim(id)'
    )
    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('no longer exports chatSsoClaim')
  })

  it('reports an ingress that no longer calls its constructor', () => {
    const findings = auditLiveness((file) =>
      file.endsWith('run-person-claim.ts')
        ? 'export function slackAskClaim(ask) {}\nexport function chatSsoClaim(id) {}'
        : file.endsWith('webhook-execution.ts')
          ? 'personClaim: slackAskClaim(ask)'
          : 'personClaim: undefined'
    )
    expect(findings).toHaveLength(1)
    expect(findings[0].file).toBe(CHAT_ROUTE)
  })
})
