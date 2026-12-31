import { GoogleGenAI } from '@google/genai'
import { createLogger } from '@sim/logger'
import { OAuth2Client } from 'google-auth-library'
import { env } from '@/lib/core/config/env'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  validateGoogleCloudLocation,
  validateGoogleCloudProject,
} from '@/lib/core/security/input-validation'
import type { StreamingExecution } from '@/executor/types'
import { executeEvaluation } from '@/providers/evaluation/execute'
import { executeGeminiRequest } from '@/providers/gemini/core'
import { getProviderDefaultModel, getProviderModels } from '@/providers/models'
import type { ProviderConfig, ProviderRequest, ProviderResponse } from '@/providers/types'
import { isGemini3OrLaterModel } from '@/providers/utils'
import { vertexDecisionsAdapter } from '@/providers/vertex/decisions'

const logger = createLogger('VertexProvider')

/**
 * Vertex AI provider
 *
 * Uses the @google/genai SDK with Vertex AI backend and OAuth authentication.
 * Shares core execution logic with Google Gemini provider.
 *
 * Authentication:
 * - Uses OAuth access token passed via googleAuthOptions.authClient
 * - Token refresh is handled at the OAuth layer before calling this provider
 */
export const vertexProvider: ProviderConfig = {
  id: 'vertex',
  name: 'Vertex AI',
  description: "Google's Vertex AI platform for Gemini models",
  version: '1.0.0',
  models: getProviderModels('vertex'),
  defaultModel: getProviderDefaultModel('vertex'),

  executeRequest: async (
    request: ProviderRequest
  ): Promise<ProviderResponse | StreamingExecution> => {
    const model = request.model.replace(/^vertex\//i, '')
    const vertexProject = request.vertexProject || env.VERTEX_PROJECT
    /** Gemini 3 and later use global or multi-region endpoints instead of legacy regions. */
    const vertexLocation = (
      request.vertexLocation ||
      env.VERTEX_LOCATION ||
      (request.evaluation || isGemini3OrLaterModel(model) ? 'global' : 'us-central1')
    ).toLowerCase()

    if (!vertexProject) {
      throw new Error(
        'Vertex AI project is required. Please provide it via VERTEX_PROJECT environment variable or vertexProject parameter.'
      )
    }

    // The @google/genai SDK interpolates location into the API hostname and project
    // into the URL path. Both must be validated before they reach the client, or a
    // crafted value relocates the request — and the attached bearer token — to an
    // arbitrary host.
    const locationValidation = validateGoogleCloudLocation(vertexLocation, 'vertexLocation')
    if (!locationValidation.isValid) {
      logger.warn('Blocked invalid Vertex AI location', { error: locationValidation.error })
      throw new Error(`Invalid Vertex AI location: ${locationValidation.error}`)
    }

    const projectValidation = validateGoogleCloudProject(vertexProject, 'vertexProject')
    if (!projectValidation.isValid) {
      logger.warn('Blocked invalid Vertex AI project', { error: projectValidation.error })
      throw new Error(`Invalid Vertex AI project: ${projectValidation.error}`)
    }

    if (!request.apiKey) {
      throw new Error(
        'Access token is required for Vertex AI. Run `gcloud auth print-access-token` to get one, or use a service account.'
      )
    }

    if (request.evaluation) {
      return executeEvaluation(request, vertexDecisionsAdapter(vertexProject, vertexLocation))
    }

    logger.info('Creating Vertex AI client', {
      project: vertexProject,
      location: vertexLocation,
      model,
    })

    // Create an OAuth2Client and set the access token
    // This allows us to use an OAuth access token with the SDK
    const authClient = new OAuth2Client()
    authClient.setCredentials({ access_token: request.apiKey })

    // Create client with Vertex AI configuration
    const ai = new GoogleGenAI({
      vertexai: true,
      project: vertexProject,
      location: vertexLocation,
      googleAuthOptions: {
        authClient,
      },
      httpOptions: { fetch: outboundFetch },
    })

    return executeGeminiRequest({
      ai,
      model,
      request,
      providerType: 'vertex',
    })
  },
}
