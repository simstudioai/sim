import {
  ModelNotAllowedError,
  ProviderNotAllowedError,
  validateModelProvider,
} from '@/ee/access-control/utils/permission-check'

/**
 * Refuses a tool call whose model the workspace's permission group denies, as the provider-call
 * path does for Agent and Translate. Tools that call a model provider directly (Vision,
 * Speech-to-Text) never reach that path, and a retired model is judged by the successor it now
 * runs on. Returns the 403 response, or null when the model is allowed or nothing names one.
 */
export async function refuseDeniedModel(
  userId: string,
  workspaceId: string | undefined,
  model: string | undefined
): Promise<Response | null> {
  if (!workspaceId || !model) return null
  try {
    await validateModelProvider(userId, workspaceId, model)
    return null
  } catch (error) {
    if (error instanceof ProviderNotAllowedError || error instanceof ModelNotAllowedError) {
      return Response.json({ success: false, error: error.message }, { status: 403 })
    }
    throw error
  }
}
