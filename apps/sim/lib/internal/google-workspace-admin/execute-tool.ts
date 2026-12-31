import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { z } from 'zod'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { MAX_JSON_API_RESPONSE_BYTES } from '@/lib/core/security/input-validation.server'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { executeToolOperationImplementation } from '@/lib/internal/tool-operations/execute'
import {
  ProviderResponseError,
  readProviderJson,
} from '@/lib/internal/tool-operations/provider-response'
import type {
  InternalToolOperationHandler,
  InternalToolOperationImplementation,
} from '@/lib/internal/tool-operations/types'
import {
  adminHeaders,
  buildUpdateUserBody,
  mapUser,
  needsExistingProfileLists,
  userPath,
} from '@/tools/google_workspace_admin/utils'

/** Text the caller may leave out. The editor sends a blank field as `null`. */
const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? undefined)

const updateUserInputSchema = z.object({
  accessToken: z.string().min(1, 'Access token is required'),
  userKey: z.string().min(1, 'userKey is required'),
  primaryEmail: optionalText,
  givenName: optionalText,
  familyName: optionalText,
  orgUnitPath: optionalText,
  recoveryEmail: optionalText,
  recoveryPhone: optionalText,
  managerEmail: optionalText,
  department: optionalText,
  jobTitle: optionalText,
  customSchemas: z.unknown(),
})

/** A Google API failure, carrying Google's own status and message. */
class GoogleAdminRequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'GoogleAdminRequestError'
  }
}

async function readGoogleJson(
  response: Response,
  failure: string,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const data = await readProviderJson(response, {
    label: 'Google Workspace Admin response body',
    maxBytes: MAX_JSON_API_RESPONSE_BYTES,
    errorMessage: ({ data }) => {
      const message = toRecord(toRecord(data).error).message
      return typeof message === 'string' && message ? message : failure
    },
    signal,
  })
  if (!isRecordLike(data)) {
    throw new GoogleAdminRequestError(`${failure}: Google sent an unreadable response`, 502)
  }
  return data
}

/**
 * Update User reads the user first when a manager, department, or job title changes, because
 * Google replaces a whole list on update: the request carries every relation and organization the
 * user already has, with only the manager relation and the primary organization changed.
 */
const updateUser: InternalToolOperationImplementation<Record<string, unknown>> = async (
  params,
  signal
) => {
  const parsed = updateUserInputSchema.safeParse(params)
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    throw new GoogleAdminRequestError(`Invalid ${issue.path.join('.')}: ${issue.message}`, 400)
  }
  const input = parsed.data
  let url: string
  let body: Record<string, unknown>
  try {
    url = userPath(input.userKey)
    body = buildUpdateUserBody(input)
  } catch (error) {
    throw new GoogleAdminRequestError(getErrorMessage(error), 400)
  }
  const headers = adminHeaders(input)
  if (needsExistingProfileLists(input)) {
    const current = await outboundFetch(`${url}?fields=relations,organizations`, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal,
    })
    const existing = await readGoogleJson(current, 'Failed to read the user', signal)
    body = buildUpdateUserBody(input, existing)
  }
  const response = await outboundFetch(url, {
    method: 'PUT',
    headers,
    body: JSON.stringify(body),
    redirect: 'error',
    signal,
  })
  const user = await readGoogleJson(response, 'Failed to update the user', signal)
  return { success: true, output: { user: mapUser(user) } }
}

export const executeGoogleWorkspaceAdminTool: InternalToolOperationHandler = async (request) => {
  if (request.toolId !== 'google_workspace_admin_update_user') {
    return Response.json(
      { success: false, error: `Unsupported Google Workspace Admin tool: ${request.toolId}` },
      { status: 500 }
    )
  }
  try {
    return await executeToolOperationImplementation(updateUser, request)
  } catch (error) {
    request.signal?.throwIfAborted()
    const status = isPayloadSizeLimitError(error)
      ? 413
      : error instanceof GoogleAdminRequestError || error instanceof ProviderResponseError
        ? error.status
        : 500
    return Response.json(
      { success: false, error: getErrorMessage(error, 'Unknown error occurred') },
      { status }
    )
  }
}
