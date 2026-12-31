import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { ollamaCloudProviderModelsQuerySchema } from '@/lib/api/contracts/providers'
import { validationErrorResponse } from '@/lib/api/server'
import { authenticateOptionalInternalSession } from '@/lib/api/server/routes'
import { isModelProviderHidden } from '@/lib/core/config/model-providers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { listProviderModels } from '@/lib/provider-models/application/list-models'

const logger = createLogger('OllamaCloudModelsAPI')

export const GET = withRouteHandler(async (request: NextRequest) => {
  if (isModelProviderHidden('ollama-cloud')) {
    logger.info('Ollama Cloud provider is blacklisted, returning empty models')
    return NextResponse.json({ models: [] })
  }

  const queryValidation = ollamaCloudProviderModelsQuerySchema.safeParse({
    workspaceId: request.nextUrl.searchParams.get('workspaceId') ?? undefined,
  })
  if (!queryValidation.success) return validationErrorResponse(queryValidation.error)
  const { workspaceId } = queryValidation.data

  const principal = workspaceId ? await authenticateOptionalInternalSession() : null
  const models = await listProviderModels('ollama-cloud', { principal, workspaceId })
  return NextResponse.json({ models })
})
