import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import {
  listPersonalApiKeys,
  personalApiKeyOperations,
} from '@/lib/api-key/application/personal-api-keys'
import { personalKeyScopesRefusal } from '@/lib/api-key/application/personal-key-scopes'
import { apiKeyCreationErrorStatus, performCreatePersonalApiKey } from '@/lib/api-key/orchestration'
import { createPersonalApiKeyContract } from '@/lib/api/contracts'
import { listPersonalApiKeysContract } from '@/lib/api/contracts/api-keys'
import { parseRequest } from '@/lib/api/server'
import {
  defineInternalJsonRoute,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { getSession } from '@/lib/auth'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'
import { captureServerEvent } from '@/lib/posthog/server'

const logger = createLogger('ApiKeysAPI')

export const GET = defineInternalJsonRoute({
  contract: listPersonalApiKeysContract,
  auth: internalSessionAuth,
  operation: personalApiKeyOperations.list,
  rateLimit: internalRateLimits.none({
    reason: 'Preserve existing personal-key settings admission',
  }),
  errorPolicy: {
    project: internalOrchestrationErrorPolicy.project,
    unhandled: () => internalErrorResponse(500, { error: 'Failed to fetch API keys' }),
  },
  mapInput: () => ({}),
  useCase: listPersonalApiKeys,
  present: ({ keys, availableScopes }) => ({
    availableScopes,
    keys: keys.map((key) => ({
      ...key,
      createdAt: key.createdAt.toISOString(),
      lastUsed: key.lastUsed?.toISOString() ?? null,
      expiresAt: key.expiresAt?.toISOString() ?? null,
    })),
  }),
})

// POST /api/users/me/api-keys - Create a new API key
export const POST = withRouteHandler(async (request: NextRequest) => {
  try {
    const session = await getSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const userId = session.user.id

    const parsed = await parseRequest(createPersonalApiKeyContract, request, {})
    if (!parsed.success) return parsed.response

    const { name, access, expiresAt } = parsed.data.body
    const scopes = parsed.data.body.scopes ?? [access === 'read' ? 'api:read' : 'api:write']

    const refusal = await personalKeyScopesRefusal(authenticatedPerson(userId), scopes)
    if (refusal) return NextResponse.json({ error: refusal }, { status: 403 })

    const result = await performCreatePersonalApiKey({
      userId,
      name,
      scopes,
      expiresAt,
      actorName: session.user.name,
      actorEmail: session.user.email,
      request,
    })
    if (!result.success || !result.key) {
      return NextResponse.json(
        { error: result.error },
        { status: apiKeyCreationErrorStatus(result.errorCode) }
      )
    }

    captureServerEvent(userId, 'api_key_created', {
      key_name: name,
      scope: 'personal',
      access: result.key.access,
      scopes,
      expires: expiresAt != null,
    })

    return NextResponse.json({ key: result.key })
  } catch (error) {
    logger.error('Failed to create API key', { error })
    return NextResponse.json({ error: 'Failed to create API key' }, { status: 500 })
  }
})
