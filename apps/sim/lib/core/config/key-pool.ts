/**
 * The platform key pool (`LLM_KEY_POOLS`) that serves a model provider's hosted models: the
 * provider's own id, except Google, whose pool is `gemini`. Dependency-free so key resolvers and
 * their callers share it without loading the key store.
 */
export function hostedKeyPool(provider: string): string {
  return provider === 'google' ? 'gemini' : provider
}
