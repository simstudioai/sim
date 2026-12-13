import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { vercelAIGatewayProviderModelsQuerySchema } from '@/lib/api/contracts/providers'
import { validationErrorResponse } from '@/lib/api/server'
import { authenticateOptionalInternalSession } from '@/lib/api/server/routes'
import { isModelProviderHidden } from '@/lib/core/config/model-providers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { listProviderModels } from '@/lib/provider-models/application/list-models'

const logger = createLogger('VercelAIGatewayModelsAPI')

export const GET = withRouteHandler(async (request: NextRequest) => {
  if (isModelProviderHidden('vercel-ai-gateway')) {
    logger.info('Vercel AI Gateway provider is blacklisted, returning empty models')
    return NextResponse.json({ models: [] })
  }

  const queryValidation = vercelAIGatewayProviderModelsQuerySchema.safeParse({
    workspaceId: request.nextUrl.searchParams.get('workspaceId') ?? undefined,
  })
  if (!queryValidation.success) return validationErrorResponse(queryValidation.error)
  const { workspaceId } = queryValidation.data

  const principal = workspaceId ? await authenticateOptionalInternalSession() : null
  const models = await listProviderModels('vercel-ai-gateway', { principal, workspaceId })
  return NextResponse.json({ models })
})
