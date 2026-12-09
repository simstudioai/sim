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
