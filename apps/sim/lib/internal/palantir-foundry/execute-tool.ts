import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { getValidationErrorMessage } from '@/lib/api/server'
import { DEFAULT_MAX_JSON_BODY_BYTES } from '@/lib/api/server/validation'
import { uploadToFoundry } from '@/lib/internal/palantir-foundry/operations'
import {
  uploadAttachmentInputSchema,
  uploadDatasetFileInputSchema,
} from '@/lib/internal/palantir-foundry/schema'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'
import {
  datasetPath,
  foundryUrl,
  mapAttachment,
  mapDatasetFile,
  segment,
} from '@/tools/palantir_foundry/utils'

const logger = createLogger('PalantirFoundryToolExecution')

function failure(error: string, status: number): Response {
  return Response.json({ success: false, output: {}, error }, { status })
}

/** Runs the Foundry tools that send file bytes; every other tool calls Foundry directly. */
export const executePalantirFoundryTool: InternalToolOperationHandler = async (request) => {
  request.signal?.throwIfAborted()
  const { userId } = request.context
  if (!userId) return failure('Authentication required', 401)
  if (
    Buffer.byteLength(JSON.stringify(request.input) ?? '', 'utf8') > DEFAULT_MAX_JSON_BODY_BYTES
  ) {
    return failure('Upload input is too large; pass a stored file instead of inline content', 413)
  }
  const context = {
    userId,
    workspaceId: request.context.workspaceId,
    fileReader: createToolFileReader(request.context),
    requestId: request.requestId,
    signal: request.signal,
  }

  try {
    switch (request.toolId) {
      case 'palantir_foundry_upload_attachment': {
        const parsed = uploadAttachmentInputSchema.safeParse(request.input)
        if (!parsed.success) return failure(getValidationErrorMessage(parsed.error), 400)
        const input = parsed.data
        return await uploadToFoundry(
          input,
          (storedName) =>
            foundryUrl(input.instanceUrl, '/ontologies/attachments/upload', {
              filename: input.fileName || storedName,
            }),
          (row) => ({ attachment: mapAttachment(row) }),
          context
        )
      }
      case 'palantir_foundry_upload_dataset_file': {
        const parsed = uploadDatasetFileInputSchema.safeParse(request.input)
        if (!parsed.success) return failure(getValidationErrorMessage(parsed.error), 400)
        const input = parsed.data
        const url = foundryUrl(
          input.instanceUrl,
          `${datasetPath(input)}/files/${segment(input.filePath, 'filePath')}/upload`,
          { branchName: input.branchName, transactionType: input.transactionType }
        )
        return await uploadToFoundry(
          input,
          () => url,
          (row) => ({ datasetFile: mapDatasetFile(row) }),
          context
        )
      }
      default:
        return failure(`Unsupported Palantir Foundry tool: ${request.toolId}`, 500)
    }
  } catch (error) {
    request.signal?.throwIfAborted()
    logger.error('Palantir Foundry upload failed', {
      error: getErrorMessage(error),
      requestId: request.requestId,
      toolId: request.toolId,
    })
    return failure(getErrorMessage(error, 'Palantir Foundry upload failed'), 500)
  }
}
