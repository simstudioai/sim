import { createLogger } from '@sim/logger'
import { alibabaProvider } from '@/providers/alibaba'
import { anthropicProvider } from '@/providers/anthropic'
import { azureAnthropicProvider } from '@/providers/azure-anthropic'
import { azureOpenAIProvider } from '@/providers/azure-openai'
import { basetenProvider } from '@/providers/baseten'
import { bedrockProvider } from '@/providers/bedrock'
import { cerebrasProvider } from '@/providers/cerebras'
import { deepseekProvider } from '@/providers/deepseek'
import { fireworksProvider } from '@/providers/fireworks'
import { googleProvider } from '@/providers/google'
import { groqProvider } from '@/providers/groq'
import { kieProvider } from '@/providers/kie'
import { kimiProvider } from '@/providers/kimi'
import { litellmProvider } from '@/providers/litellm'
import { metaProvider } from '@/providers/meta'
import { minimaxProvider } from '@/providers/minimax'
import { mistralProvider } from '@/providers/mistral'
import { nebiusProvider } from '@/providers/nebius'
import { nvidiaProvider } from '@/providers/nvidia'
import { ollamaProvider } from '@/providers/ollama'
import { ollamaCloudProvider } from '@/providers/ollama-cloud'
import { openaiProvider } from '@/providers/openai'
import { openRouterProvider } from '@/providers/openrouter'
import { sakanaProvider } from '@/providers/sakana'
import { scalewayProvider } from '@/providers/scaleway'
import { thinkingMachinesProvider } from '@/providers/thinkingmachines'
import { togetherProvider } from '@/providers/together'
import type { ProviderConfig, ProviderId } from '@/providers/types'
import { typesafeProvider } from '@/providers/typesafe'
import { vercelAIGatewayProvider } from '@/providers/vercel-ai-gateway'
import { vertexProvider } from '@/providers/vertex'
import { vllmProvider } from '@/providers/vllm'
import { xAIProvider } from '@/providers/xai'
import { zaiProvider } from '@/providers/zai'

const logger = createLogger('ProviderRegistry')

const providerRegistry: Record<ProviderId, ProviderConfig> = {
  openai: openaiProvider,
  anthropic: anthropicProvider,
  'azure-anthropic': azureAnthropicProvider,
  google: googleProvider,
  vertex: vertexProvider,
  deepseek: deepseekProvider,
  xai: xAIProvider,
  cerebras: cerebrasProvider,
  groq: groqProvider,
  sakana: sakanaProvider,
  typesafe: typesafeProvider,
  nvidia: nvidiaProvider,
  meta: metaProvider,
  zai: zaiProvider,
  kimi: kimiProvider,
  kie: kieProvider,
  vllm: vllmProvider,
  litellm: litellmProvider,
  mistral: mistralProvider,
  'azure-openai': azureOpenAIProvider,
  openrouter: openRouterProvider,
  fireworks: fireworksProvider,
  together: togetherProvider,
  baseten: basetenProvider,
  nebius: nebiusProvider,
  thinkingmachines: thinkingMachinesProvider,
  minimax: minimaxProvider,
  alibaba: alibabaProvider,
  ollama: ollamaProvider,
  'ollama-cloud': ollamaCloudProvider,
  'vercel-ai-gateway': vercelAIGatewayProvider,
  scaleway: scalewayProvider,
  bedrock: bedrockProvider,
}

export async function getProviderExecutor(
  providerId: ProviderId
): Promise<ProviderConfig | undefined> {
  const provider = providerRegistry[providerId]
  if (!provider) {
    logger.error(`Provider not found: ${providerId}`)
    return undefined
  }
  return provider
}
