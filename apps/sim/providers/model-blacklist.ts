import { env } from '@/lib/core/config/env'

/**
 * Parses `BLACKLISTED_MODELS`, which takes exact model names (`gpt-4,claude-3-opus`) and
 * prefix patterns ending in `*` (`claude-*,gpt-4-*`).
 */
function getBlacklistedModels(): { models: string[]; prefixes: string[] } {
  if (!env.BLACKLISTED_MODELS) return { models: [], prefixes: [] }

  const entries = env.BLACKLISTED_MODELS.split(',').map((m) => m.trim().toLowerCase())
  const models = entries.filter((e) => !e.endsWith('*'))
  const prefixes = entries.filter((e) => e.endsWith('*')).map((e) => e.slice(0, -1))

  return { models, prefixes }
}

/**
 * Whether `BLACKLISTED_MODELS` hides a model. Kept apart from `@/providers/utils` so the
 * deployment's default-model check, which the root layout and block utilities load, does not
 * pull in that module's imports.
 */
export function isModelBlacklisted(model: string): boolean {
  const lowerModel = model.toLowerCase()
  const blacklist = getBlacklistedModels()

  if (blacklist.models.includes(lowerModel)) {
    return true
  }

  if (blacklist.prefixes.some((prefix) => lowerModel.startsWith(prefix))) {
    return true
  }

  return false
}
