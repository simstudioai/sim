import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseTextWithLimit,
} from '@/lib/core/utils/stream-limits'
import type { EvaluationAdapter } from '@/providers/evaluation/execute'
import { geminiDecisionsFormat } from '@/providers/google/decisions'

const DECISION_HOSTS: Record<string, string> = {
  global: 'aiplatform.googleapis.com',
  us: 'aiplatform.us.rep.googleapis.com',
  eu: 'aiplatform.eu.rep.googleapis.com',
}

/**
 * Vertex AI serves decisions only from the global, US, and EU endpoints:
 * https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions/developer-guide
 *
 * `project` and `location` must already be validated: they build the URL the token is sent to.
 */
export function vertexDecisionsAdapter(project: string, location: string): EvaluationAdapter {
  if (!Object.hasOwn(DECISION_HOSTS, location)) {
    throw new Error(
      `Decision models on Vertex AI run only in the global, us, or eu location, not ${location}`
    )
  }
  return {
    ...geminiDecisionsFormat,
    buildBody: (call) =>
      geminiDecisionsFormat.buildBody({ ...call, model: call.model.replace(/^vertex\//i, '') }),
    vendor: 'Vertex AI',
    url: `https://${DECISION_HOSTS[location]}/v1beta1/projects/${project}/locations/${location}/decisions`,
    headers: (accessToken) => ({ Authorization: `Bearer ${accessToken}` }),
    fetch: (url, init) => fetchWithQuotaProject(url, init, project),
  }
}

/**
 * A personal Google login must name the project to bill, and a service account must not unless it
 * holds an extra role. A token does not say which it is, so the project is named only when Google
 * asks for it.
 */
async function fetchWithQuotaProject(
  url: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
  project: string
): Promise<Response> {
  const response = await outboundFetch(url, init)
  if (response.status !== 403) return response
  const body = await readResponseTextWithLimit(response, {
    maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
    label: 'Vertex AI evaluation error response',
    signal: init?.signal ?? undefined,
  })
  if (!body.includes('USER_PROJECT_MISSING')) {
    return new Response(body, { status: response.status, headers: response.headers })
  }
  const headers = new Headers(init?.headers)
  headers.set('X-Goog-User-Project', project)
  return outboundFetch(url, { ...init, headers })
}
