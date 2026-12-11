import type { CachePointBlock, SystemContentBlock, Tool } from '@aws-sdk/client-bedrock-runtime'
import { getBedrockBaseModelId } from '@/providers/bedrock/model-id'
import type { ModelCapabilities } from '@/providers/models'
import type { ProviderRequest } from '@/providers/types'

/**
 * A Converse cache checkpoint with the default 5-minute TTL, which every Claude model on
 * Bedrock accepts. Checkpoints are processed tools → system → messages, so one after the last
 * tool and one after the last system block cache the static prefix, using 2 of Claude's 4.
 *
 * Source: https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html
 */
const CACHE_POINT: CachePointBlock = { type: 'default' }

/**
 * Whether to place cache checkpoints: the caller opted in, the model is Claude (the only
 * Bedrock family whose `tools` accept checkpoints), and the catalog declares explicit prompt
 * caching for it. Unknown models and inference profile ARNs declare none, so their requests
 * are unchanged.
 */
export function shouldCacheBedrockPrefix(
  request: ProviderRequest,
  canonicalModelId: string,
  capabilities: ModelCapabilities | null
): boolean {
  return (
    request.promptCaching === true &&
    getBedrockBaseModelId(canonicalModelId).startsWith('anthropic.') &&
    Boolean(capabilities?.promptCaching)
  )
}

/** Appends a checkpoint after the system blocks, or returns them unchanged when there are none. */
export function withSystemCachePoint(system: SystemContentBlock[]): SystemContentBlock[] {
  return system.length > 0 ? [...system, { cachePoint: CACHE_POINT }] : system
}

/** Appends a checkpoint after the tool definitions, or returns them unchanged when there are none. */
export function withToolsCachePoint(tools: Tool[]): Tool[] {
  return tools.length > 0 ? [...tools, { cachePoint: CACHE_POINT }] : tools
}
