import { createHash } from 'node:crypto'
import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import type { SpeechSession } from '@sim/speech-protocol'
import {
  type BillingAttributionSnapshot,
  checkAttributedUsageLimits,
  resolveBillingAttribution,
  resolveOrganizationBillingAttribution,
  toBillingContext,
} from '@/lib/billing/core/attribution'
import { recordUsage } from '@/lib/billing/core/usage-log'
import { checkAndBillPayerOverageThreshold } from '@/lib/billing/threshold-billing'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application/authorized-workspace-use-case'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { requireAllowedWorkspacePrincipal } from '@/lib/core/application/workspace-authorization'
import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'
import { getCostMultiplier } from '@/lib/core/config/env-flags'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { type ResourceOwner, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { DICTATION_MAX_SESSION_MS } from '@/lib/speech/config'
import { SpeechTokenError, selectRealtimeSpeechAdapter } from '@/lib/speech/realtime'
import { dictationSessionCost } from '@/lib/speech/realtime/catalog'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

const logger = createLogger('SpeechToken')
const VOICE_SESSION_MAX_MINUTES = DICTATION_MAX_SESSION_MS / 60_000

/**
 * permission-group-exempt: Voice dictation is an input aid shared across product surfaces.
 */
export const speechTokenOperation = defineWorkspaceOperation({
  id: 'speech.token.create',
  minimumRole: 'read',
  mutates: true,
  workspaceApiKey: 'deny',
  principalKinds: ['session'],
  capability: 'none',
})

/**
 * permission-group-exempt: Voice dictation is an input aid shared across product surfaces.
 */
const organizationSpeechTokenOperation = defineOrganizationOperation({
  id: 'speech.token.create',
  minimumRole: 'member',
  principalKinds: ['session'],
  capability: 'none',
})

/** What tells one session apart from every other, for its usage record: it carries its credential. */
function sessionReference(session: SpeechSession): string {
  const credential = [session.url, ...(session.subprotocols ?? [])].join('\n')
  return `voice-input:${createHash('sha256').update(credential).digest('hex')}`
}

/**
 * An ElevenLabs session with its token alone beside it, for dictation in a browser tab still
 * running the bundle from before sessions, which reads only `token`. Remove after one release.
 */
function withLegacyToken(session: SpeechSession): SpeechSession & { token?: string } {
  if (session.protocol !== 'elevenlabs-realtime') return session
  const token = new URL(session.url).searchParams.get('token')
  return token ? { ...session, token } : session
}

async function issueSpeechToken(
  actorUserId: string,
  billingAttribution: BillingAttributionSnapshot,
  protocols: readonly string[] | undefined
): Promise<SpeechSession & { token?: string }> {
  // Refused before anything is minted or billed, for a client that cannot speak the provider.
  const adapter = selectRealtimeSpeechAdapter(protocols)
  /** Admission remains bounded by the per-user token bucket; billing has no reservation primitive. */
  const usageCheck = await checkAttributedUsageLimits(billingAttribution)
  if (usageCheck.isExceeded) {
    throw new SpeechTokenError(
      'usage_limit',
      usageCheck.message || 'Usage limit exceeded. Please upgrade your plan to continue.',
      usageCheck.scope
    )
  }

  const session = await adapter.createSession({
    purpose: 'dictation',
    diarize: false,
    maxMs: DICTATION_MAX_SESSION_MS,
    userId: actorUserId,
  })
  try {
    await recordUsage({
      userId: actorUserId,
      ...(billingAttribution.workspaceId ? { workspaceId: billingAttribution.workspaceId } : {}),
      ...toBillingContext(billingAttribution),
      entries: [
        {
          category: 'fixed',
          source: 'voice-input',
          description: `Voice input session (${VOICE_SESSION_MAX_MINUTES} min)`,
          cost:
            dictationSessionCost(VOICE_SESSION_MAX_MINUTES, adapter.model('dictation')) *
            getCostMultiplier(),
          sourceReference: sessionReference(session),
        },
      ],
    })
    await checkAndBillPayerOverageThreshold(billingAttribution.billingEntity)
  } catch (error) {
    logger.warn('Failed to record voice input usage, continuing:', error)
  }
  return withLegacyToken(session)
}

const createWorkspaceSpeechToken = defineAuthorizedWorkspaceUseCase({
  operation: speechTokenOperation,
  resolveContext: ({ input }: { input: { workspaceId: string; protocols?: string[] } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  async execute({ principal, context, input }) {
    const attribution = await resolveBillingAttribution({
      actorUserId: principal.userId,
      workspaceId: context.workspaceId,
    })
    return issueSpeechToken(principal.userId, attribution, input.protocols)
  },
})

/** Opens a metered dictation session under the caller's current workspace or organization membership. */
export const createSpeechToken = {
  operation: speechTokenOperation,
  async execute({
    principal,
    input,
  }: {
    principal: Principal
    input: ResourceOwner & { protocols?: string[] }
  }) {
    requireAllowedWorkspacePrincipal(principal, speechTokenOperation)
    const scope = resourceScopeFromOwner(input)
    if (scope.kind === 'workspace') {
      return createWorkspaceSpeechToken.execute({
        principal,
        input: { ...scope, protocols: input.protocols },
      })
    }
    const context = await authorizeOrganizationOperation(
      principal,
      organizationSpeechTokenOperation,
      scope
    )
    // The workspace path gets its outbound scope from its use case; this one sets its own.
    return runWithOutboundOrganization(context.organizationId, async () => {
      const attribution = await resolveOrganizationBillingAttribution({
        actorUserId: context.userId,
        organizationId: context.organizationId,
      })
      return issueSpeechToken(context.userId, attribution, input.protocols)
    })
  },
}
