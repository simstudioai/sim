import { exportAdminWorkspace } from '@/lib/admin/workspaces/export'
import { adminV1ExportWorkspaceContract } from '@/lib/api/contracts/v1/admin'
import { adminBinaryErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalBinaryRoute } from '@/lib/api/server/routes'
import { encodeFilenameForHeader } from '@/lib/uploads/server/delivery'

/** Exports the raw, unsanitized workspace for backup and restore, as a ZIP or JSON. */
export const GET = defineInternalBinaryRoute({
  ...adminRoute,
  contract: adminV1ExportWorkspaceContract,
  operation: exportAdminWorkspace.operation,
  useCase: exportAdminWorkspace,
  errorPolicy: adminBinaryErrorPolicy('Failed to export workspace'),
  headSafe: false,
  mapInput: ({ params, query }) => ({ workspaceId: params.id, format: query.format }),
  present: (result) =>
    result.format === 'json'
      ? { body: JSON.stringify({ data: result.payload }), contentType: 'application/json' }
      : {
          body: result.archive,
          contentType: 'application/zip',
          contentDisposition: `attachment; ${encodeFilenameForHeader(result.filename)}`,
          contentLength: result.archive.byteLength,
        },
})
