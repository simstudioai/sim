import type { BYOKProviderId } from '@/tools/types'

/**
 * Providers Sim never serves on a platform key, hosted or self-hosted: a request runs on the
 * workspace's BYOK key, else the caller's own key, else fails. Values are display names.
 */
export const BYOK_ONLY_PROVIDERS = {
  nebius: 'Nebius',
  thinkingmachines: 'Thinking Machines',
  minimax: 'MiniMax',
  alibaba: 'Alibaba Cloud',
  bf16: 'BF16',
  'ollama-cloud': 'Ollama Cloud',
  kie: 'Kie',
  'vercel-ai-gateway': 'Vercel AI Gateway',
} as const satisfies Partial<Record<BYOKProviderId, string>>

/** Whether `provider` runs only on a BYOK key or the caller's own key, never a platform key. */
export function isBYOKOnlyProvider(provider: string): provider is keyof typeof BYOK_ONLY_PROVIDERS {
  return Object.hasOwn(BYOK_ONLY_PROVIDERS, provider)
}

/**
 * Providers whose models `getApiKeyWithBYOK` serves on the workspace's BYOK key on hosted Sim for
 * every model that shows the API Key field (hosted catalogue models hide it): the BYOK-only
 * providers, Fireworks, Together AI, Baseten and Mistral. OpenAI, Anthropic, Google and the other
 * hosted providers consult BYOK only for their hosted models, so a model of theirs that shows the
 * field still needs a key typed there. Keep this in step with `getApiKeyWithBYOK`.
 */
const HOSTED_WORKSPACE_KEY_PROVIDERS: ReadonlySet<string> = new Set([
  ...Object.keys(BYOK_ONLY_PROVIDERS),
  'fireworks',
  'together',
  'baseten',
  'mistral',
])

/** Whether a workspace BYOK key alone runs `provider`'s models on hosted Sim. */
export function runsOnHostedWorkspaceKey(provider: string): boolean {
  return HOSTED_WORKSPACE_KEY_PROVIDERS.has(provider)
}
