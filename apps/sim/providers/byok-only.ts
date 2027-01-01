import { isBYOKOnlyModel } from '@/providers/models'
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
  'ollama-cloud': 'Ollama Cloud',
  kie: 'Kie',
  'vercel-ai-gateway': 'Vercel AI Gateway',
} as const satisfies Partial<Record<BYOKProviderId, string>>

/** Whether `provider` runs only on a BYOK key or the caller's own key, never a platform key. */
export function isBYOKOnlyProvider(provider: string): provider is keyof typeof BYOK_ONLY_PROVIDERS {
  return Object.hasOwn(BYOK_ONLY_PROVIDERS, provider)
}

/**
 * Providers whose models `getApiKeyWithBYOK` serves on the workspace's BYOK key, hosted or
 * self-hosted, for every model that shows the API Key field: the BYOK-only providers, Fireworks,
 * Together AI, Baseten and Mistral. Keep both sets in step with `getApiKeyWithBYOK`.
 */
const WORKSPACE_KEY_PROVIDERS: ReadonlySet<string> = new Set([
  ...Object.keys(BYOK_ONLY_PROVIDERS),
  'fireworks',
  'together',
  'baseten',
  'mistral',
])

/**
 * Providers whose hosted models run on Sim's own keys on hosted Sim, which consults BYOK for those
 * models and their `byokOnly` ones: any other model of theirs needs a key typed into it there.
 * Self-hosted, every model of theirs runs on the workspace's BYOK key.
 */
const HOSTED_MODEL_PROVIDERS: ReadonlySet<string> = new Set([
  'openai',
  'anthropic',
  'google',
  'zai',
  'xai',
  'kimi',
  'typesafe',
])

/** Whether a workspace BYOK key alone runs `model` of `provider` where it shows the API Key field. */
export function runsOnWorkspaceKey(provider: string, model: string, hosted: boolean): boolean {
  return (
    WORKSPACE_KEY_PROVIDERS.has(provider) ||
    (HOSTED_MODEL_PROVIDERS.has(provider) && (!hosted || isBYOKOnlyModel(model)))
  )
}
