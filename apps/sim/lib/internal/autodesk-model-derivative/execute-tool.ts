import {
  downloadAutodeskDerivative,
  getAutodeskObjectTree,
  getAutodeskProperties,
  queryAutodeskProperties,
} from '@/lib/internal/autodesk-model-derivative/operations'
import {
  autodeskDownloadDerivativeInputSchema,
  autodeskObjectTreeInputSchema,
  autodeskQueryPropertiesInputSchema,
} from '@/lib/internal/autodesk-model-derivative/schema'
import {
  autodeskFailureResponse,
  invalidInputResponse,
  oversizedInputResponse,
} from '@/lib/internal/autodesk-oss/responses'
import type {
  InternalToolOperationHandler,
  InternalToolOperationResult,
} from '@/lib/internal/tool-operations/types'

export const executeAutodeskModelDerivativeTool: InternalToolOperationHandler<
  InternalToolOperationResult
> = async (request) => {
  request.signal?.throwIfAborted()
  const oversized = oversizedInputResponse(request.input)
  if (oversized) return oversized
  const context = { signal: request.signal }
  try {
    switch (request.toolId) {
      case 'autodesk_model_derivative_get_object_tree': {
        const parsed = autodeskObjectTreeInputSchema.safeParse(request.input)
        if (!parsed.success) return invalidInputResponse(parsed.error)
        return Response.json(await getAutodeskObjectTree(parsed.data, context))
      }
      case 'autodesk_model_derivative_get_properties': {
        const parsed = autodeskObjectTreeInputSchema.safeParse(request.input)
        if (!parsed.success) return invalidInputResponse(parsed.error)
        return Response.json(await getAutodeskProperties(parsed.data, context))
      }
      case 'autodesk_model_derivative_query_properties': {
        const parsed = autodeskQueryPropertiesInputSchema.safeParse(request.input)
        if (!parsed.success) return invalidInputResponse(parsed.error)
        return Response.json(await queryAutodeskProperties(parsed.data, context))
      }
      case 'autodesk_model_derivative_download_derivative': {
        const parsed = autodeskDownloadDerivativeInputSchema.safeParse(request.input)
        if (!parsed.success) return invalidInputResponse(parsed.error)
        return await downloadAutodeskDerivative(parsed.data, context)
      }
      default:
        return Response.json(
          {
            success: false,
            error: `Unsupported Autodesk Model Derivative tool: ${request.toolId}`,
          },
          { status: 500 }
        )
    }
  } catch (error) {
    request.signal?.throwIfAborted()
    return autodeskFailureResponse(error, 'Autodesk Model Derivative request failed')
  }
}
