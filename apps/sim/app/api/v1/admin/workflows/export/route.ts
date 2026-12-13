import { adminPagination } from '@/lib/admin/pagination'
import { exportAdminWorkflows } from '@/lib/admin/workflows/export'
import { adminV1ExportWorkflowsContract } from '@/lib/api/contracts/v1/admin'
import { adminBinaryErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalBinaryRoute } from '@/lib/api/server/routes'

export const POST = defineInternalBinaryRoute({
  ...adminRoute,
  contract: adminV1ExportWorkflowsContract,
  operation: exportAdminWorkflows.operation,
  useCase: exportAdminWorkflows,
  errorPolicy: adminBinaryErrorPolicy('Failed to export workflows'),
  mapInput: ({ query, body }) => ({ ids: body.ids, format: query.format }),
  present: (result) =>
    result.format === 'json'
      ? {
          body: JSON.stringify({
            data: result.workflows,
            pagination: adminPagination(result.workflows.length, result.workflows.length, 0),
          }),
          contentType: 'application/json',
        }
      : {
          body: result.archive,
          contentType: 'application/zip',
          contentDisposition: `attachment; filename="${result.filename}"`,
          contentLength: result.archive.byteLength,
        },
})
