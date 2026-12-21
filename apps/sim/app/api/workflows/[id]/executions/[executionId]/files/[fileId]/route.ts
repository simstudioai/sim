import { downloadWorkflowRunFileContract } from '@/lib/api/contracts/workflows'
import {
  defineInternalBinaryRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { encodeFilenameForHeader } from '@/lib/uploads/server/delivery'
import { internalWorkflowErrorPolicies } from '@/lib/workflows/api'
import { downloadWorkflowRunFileStream } from '@/lib/workflows/application/download-workflow-run-file'

export const dynamic = 'force-dynamic'

/**
 * GET /api/workflows/[id]/executions/[executionId]/files/[fileId] — downloads a file a run
 * produced, from its log details. `headSafe: false` because it records a `FILE_DOWNLOADED` audit
 * event.
 */
export const GET = defineInternalBinaryRoute({
  contract: downloadWorkflowRunFileContract,
  auth: internalSessionAuth,
  headSafe: false,
  operation: downloadWorkflowRunFileStream.operation,
  rateLimit: internalRateLimits.none({ reason: 'Workspace member run file download' }),
  errorPolicy: internalWorkflowErrorPolicies.concealRunAuthorization,
  mapInput: ({ params }) => ({
    workflowId: params.id,
    runId: params.executionId,
    fileId: params.fileId,
    includeArchivedWorkflow: true,
  }),
  useCase: downloadWorkflowRunFileStream,
  present: ({ file, stream, contentType, contentLength }) => ({
    body: stream,
    contentType,
    contentDisposition: `attachment; ${encodeFilenameForHeader(file.name)}`,
    contentLength,
    headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  }),
})
