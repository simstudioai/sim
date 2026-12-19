import { createLogger } from '@sim/logger'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { fileDeleteContract } from '@/lib/api/contracts/storage-transfer'
import { getValidationErrorMessage, parseRequest } from '@/lib/api/server'
import {
  authenticateOptionalInternalSession,
  concealCrossTenantResourceError,
} from '@/lib/api/server/routes'
import { checkSessionOrInternalAuth } from '@/lib/auth/hybrid'
import { asOrchestrationError, statusForOrchestrationError } from '@/lib/core/orchestration/types'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { deleteFile } from '@/lib/uploads/core/storage-service'
import { deleteFileMetadata, resolveStoredFileOwner } from '@/lib/uploads/server/metadata'
import { extractStorageKey, tryInferContextFromKey } from '@/lib/uploads/utils/file'
import { deleteWorkspaceFileByKeyOperation } from '@/lib/workspace-files/application/delete-workspace-file'
import { verifyFileAccess, verifyKBFileWriteAccess } from '@/app/api/files/authorization'
import {
  createFileErrorResponse,
  createSuccessResponse,
  extractFilename,
  FileNotFoundError,
  InvalidRequestError,
} from '@/app/api/files/utils'

export const dynamic = 'force-dynamic'

const logger = createLogger('FilesDeleteAPI')

/**
 * Main API route handler for file deletion
 */
export const POST = withRouteHandler(async (request: NextRequest) => {
  try {
    const authResult = await checkSessionOrInternalAuth(request, { requireWorkflowId: false })

    if (!authResult.success || !authResult.userId) {
      logger.warn('Unauthorized file delete request', {
        error: authResult.error || 'Missing userId',
      })
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const userId = authResult.userId

    const parsed = await parseRequest(
      fileDeleteContract,
      request,
      {},
      {
        validationErrorResponse: (error) =>
          createFileErrorResponse(
            new InvalidRequestError(getValidationErrorMessage(error, 'Invalid request data'))
          ),
      }
    )
    if (!parsed.success) return parsed.response

    const { filePath, context } = parsed.data.body

    logger.info('File delete request received:', { filePath, context, userId })

    if (!filePath) {
      throw new InvalidRequestError('No file path provided')
    }

    try {
      const key = extractStorageKeyFromPath(filePath)

      // Derive context from the trusted key prefix, never the client-supplied value; a supplied context must agree with the key.
      const storageContext = tryInferContextFromKey(key)
      if (!storageContext) throw new FileNotFoundError(`File not found: ${key}`)
      if (context && context !== storageContext) {
        logger.warn('File delete context mismatch', { key, context, inferred: storageContext })
        throw new InvalidRequestError(`Provided context "${context}" does not match the file key`)
      }

      // A `workspace/` key that is not a chat upload is deleted as the Files page deletes it: soft,
      // audited, bytes kept. Owned files, orphaned keys and already-deleted rows answer not found.
      if (
        storageContext === 'workspace' &&
        (await resolveStoredFileOwner(key)).context === 'workspace'
      ) {
        return await deleteWorkspaceFileByKey(request, key)
      }

      // Deletes require write/admin on the owning workspace; KB deletes are binding-only with no read fallback.
      const hasAccess =
        storageContext === 'knowledge-base'
          ? await verifyKBFileWriteAccess(key, userId)
          : await verifyFileAccess(key, userId, undefined, storageContext, {
              requireWrite: true,
            })

      if (!hasAccess) {
        logger.warn('Unauthorized file delete attempt', { userId, key, context: storageContext })
        throw new FileNotFoundError(`File not found: ${key}`)
      }

      logger.info(`Deleting file with key: ${key}, context: ${storageContext}`)

      await deleteFile({
        key,
        context: storageContext,
      })
      await deleteFileMetadata(key)

      logger.info(`File successfully deleted: ${key}`)

      return createSuccessResponse({
        success: true,
        message: 'File deleted successfully',
      })
    } catch (error) {
      logger.error('Error deleting file:', error)

      if (error instanceof FileNotFoundError) {
        return createFileErrorResponse(error)
      }

      return createFileErrorResponse(
        error instanceof Error ? error : new Error('Failed to delete file')
      )
    }
  } catch (error) {
    logger.error('Error parsing request:', error)
    return createFileErrorResponse(error instanceof Error ? error : new Error('Invalid request'))
  }
})

async function deleteWorkspaceFileByKey(request: NextRequest, key: string): Promise<NextResponse> {
  const principal = await authenticateOptionalInternalSession()
  if (!principal) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    await deleteWorkspaceFileByKeyOperation.execute({ principal, input: { key }, request })
  } catch (error) {
    const orchestrationError = asOrchestrationError(
      concealCrossTenantResourceError(error, 'File not found')
    )
    if (!orchestrationError) throw error
    if (orchestrationError.code === 'not_found') {
      throw new FileNotFoundError(`File not found: ${key}`)
    }
    return createFileErrorResponse(
      orchestrationError,
      statusForOrchestrationError(orchestrationError.code)
    )
  }
  logger.info('Workspace file deleted by storage key', { key })
  return createSuccessResponse({ success: true, message: 'File deleted successfully' })
}

/**
 * Extract storage key from file path
 */
function extractStorageKeyFromPath(filePath: string): string {
  if (filePath.startsWith('/api/files/serve/')) {
    return extractStorageKey(filePath)
  }

  return extractFilename(filePath)
}
