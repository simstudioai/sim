import { exportAdminFolder } from '@/lib/admin/folders/export'
import { adminV1ExportFolderContract } from '@/lib/api/contracts/v1/admin'
import { adminBinaryErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalBinaryRoute } from '@/lib/api/server/routes'
import { encodeFilenameForHeader } from '@/lib/uploads/server/delivery'

/**
 * Exports a folder with its workflows and subfolders. `json` is the raw stored state; `zip` is
 * sanitized and does not restore faithfully.
 */
export const GET = defineInternalBinaryRoute({
  ...adminRoute,
  contract: adminV1ExportFolderContract,
  operation: exportAdminFolder.operation,
  useCase: exportAdminFolder,
  headSafe: false,
  errorPolicy: adminBinaryErrorPolicy('Failed to export folder'),
  mapInput: ({ params, query }) => ({ folderId: params.id, format: query.format }),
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
