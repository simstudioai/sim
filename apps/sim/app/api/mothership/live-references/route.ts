import { readLiveReferencesContract } from '@/lib/api/contracts/mothership-live-references'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
} from '@/lib/api/server/routes'
import { internalCopilotAuth } from '@/lib/mothership/auth/internal'
import {
  LIVE_REFERENCES_AUDIENCE,
  readLiveReferences,
} from '@/lib/mothership/chat/application/read-live-references'

export const POST = defineInternalJsonRoute({
  contract: readLiveReferencesContract,
  auth: internalCopilotAuth(LIVE_REFERENCES_AUDIENCE, { organization: true }),
  operation: readLiveReferences.operation,
  rateLimit: internalRateLimits.none({
    reason: 'Authenticated worker reads what a chat is about before each model request.',
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ body }, { principal }) => ({
    ...body,
    organizationId: principal.kind === 'organization_delegated' ? principal.organizationId : '',
  }),
  useCase: readLiveReferences,
})
