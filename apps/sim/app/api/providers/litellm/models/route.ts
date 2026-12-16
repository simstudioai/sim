import { type NextRequest, NextResponse } from 'next/server'
import { litellmProviderModelsQuerySchema } from '@/lib/api/contracts/providers'
import { validationErrorResponse } from '@/lib/api/server'
import { authenticateOptionalInternalSession } from '@/lib/api/server/routes'
import { isModelProviderHidden } from '@/lib/core/config/model-providers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { listLitellmModels } from '@/lib/provider-models/application/list-models'

/**
 * Lists the LiteLLM models the caller can use: the workspace's stored endpoint for a signed-in
 * member, else the deployment's server. Lists none when the provider is blacklisted, unconfigured,
 * or unreachable.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  if (isModelProviderHidden('litellm')) return NextResponse.json({ models: [] })

  const queryValidation = litellmProviderModelsQuerySchema.safeParse({
    workspaceId: request.nextUrl.searchParams.get('workspaceId') ?? undefined,
  })
  if (!queryValidation.success) return validationErrorResponse(queryValidation.error)
  const { workspaceId } = queryValidation.data

  const principal = workspaceId ? await authenticateOptionalInternalSession() : null
  const models = await listLitellmModels({ principal, workspaceId })
  return NextResponse.json({ models })
})
