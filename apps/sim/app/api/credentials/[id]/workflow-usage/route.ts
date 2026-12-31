import {
  CREDENTIAL_WORKFLOW_USAGE_LIMIT,
  getCredentialWorkflowUsageContract,
} from '@/lib/api/contracts/credentials'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  credentialValidationParseOptions,
  internalCredentialErrorPolicy,
} from '@/lib/credentials/api/route-policies'
import { listCredentialWorkflowUsageUseCase } from '@/lib/credentials/application/list-workflow-usage'
import { credentialOperations } from '@/lib/credentials/application/operations'

/** GET /api/credentials/[id]/workflow-usage — deployed workflows a disconnect would break. */
export const GET = defineInternalJsonRoute({
  contract: getCredentialWorkflowUsageContract,
  auth: internalSessionAuth,
  operation: credentialOperations.listWorkflowUsage,
  rateLimit: internalRateLimits.user({ bucketName: 'credentials.workflow_usage.list' }),
  errorPolicy: internalCredentialErrorPolicy,
  parseOptions: credentialValidationParseOptions,
  mapInput: ({ params, query }) => ({
    credentialId: params.id,
    workspaceId: query.workspaceId,
    limit: CREDENTIAL_WORKFLOW_USAGE_LIMIT,
  }),
  useCase: listCredentialWorkflowUsageUseCase,
  present: (usage) => usage,
})
