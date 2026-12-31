import {
  createWorkflowTestContract,
  listWorkflowTestsContract,
} from '@/lib/api/contracts/workflow-tests'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { workflowTestOperations } from '@/lib/workflow-tests/application/operations'
import { createWorkflowTest, listWorkflowTests } from '@/lib/workflow-tests/application/tests'

export const GET = defineInternalJsonRoute({
  contract: listWorkflowTestsContract,
  auth: internalSessionAuth,
  operation: workflowTestOperations.read,
  rateLimit: internalRateLimits.user({
    bucketName: 'workflow-tests-read',
    // A running test polls these every 3s from each open page and chat tab.
    config: { maxTokens: 240, refillRate: 120, refillIntervalMs: 60_000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, query }) => ({ workspaceId: params.id, version: query.version }),
  useCase: listWorkflowTests,
})

export const POST = defineInternalJsonRoute({
  contract: createWorkflowTestContract,
  auth: internalSessionAuth,
  operation: workflowTestOperations.create,
  rateLimit: internalRateLimits.user({ bucketName: 'workflow-tests' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ workspaceId: params.id, ...body }),
  useCase: createWorkflowTest,
})
