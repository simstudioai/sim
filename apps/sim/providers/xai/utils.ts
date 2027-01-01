import type { ConversationProtocol } from '@/lib/memory/conversation-types'

const MULTI_AGENT_MODEL = 'grok-4.20-multi-agent-0309'

/** Grok models xAI documents only on its Responses API; the rest run on Chat Completions. */
const RESPONSES_MODELS: ReadonlySet<string> = new Set(['grok-5-beta', MULTI_AGENT_MODEL])

/** xAI runs its own tools inside the multi-agent model and rejects ones the caller defines. */
export function supportsXaiClientTools(model: string): boolean {
  return model.toLowerCase() !== MULTI_AGENT_MODEL
}

export function getXaiConversationProtocol(model: string): ConversationProtocol {
  return RESPONSES_MODELS.has(model.toLowerCase()) ? 'responses' : 'chat-completions'
}

/**
 * Creates a response format payload for xAI requests with JSON schema.
 */
export function createResponseFormatPayload(
  basePayload: any,
  responseFormat: any,
  messages: any[] = basePayload.messages
) {
  return {
    ...basePayload,
    messages,
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: responseFormat.name || 'structured_response',
        schema: responseFormat.schema || responseFormat,
        strict: responseFormat.strict !== false,
      },
    },
  }
}
