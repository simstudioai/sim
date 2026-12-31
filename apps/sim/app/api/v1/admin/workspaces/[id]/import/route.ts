import { importAdminWorkspace } from '@/lib/admin/workspaces/import'
import { adminV1ImportWorkspaceContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import {
  defineInternalJsonRoute,
  extendInternalErrorPolicy,
  internalErrorResponse,
} from '@/lib/api/server/routes'
import {
  AdminImportBodyTooLargeError,
  readAdminWorkspaceImportSource,
} from '@/app/api/v1/admin/workspaces/[id]/import/body'

/**
 * Imports workflows from a JSON `{ workflows }` body, a raw ZIP, or a multipart form whose `file`
 * field is the ZIP.
 */
export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ImportWorkspaceContract,
  operation: importAdminWorkspace.operation,
  useCase: importAdminWorkspace,
  errorPolicy: extendInternalErrorPolicy(adminErrorPolicy('Failed to import workflows'), (error) =>
    error instanceof AdminImportBodyTooLargeError
      ? internalErrorResponse(413, { error: error.message })
      : null
  ),
  mapInput: ({ params, query }, { request }) => ({
    workspaceId: params.id,
    createFolders: query.createFolders,
    rootFolderName: query.rootFolderName,
    readSource: () => readAdminWorkspaceImportSource(request),
  }),
})
