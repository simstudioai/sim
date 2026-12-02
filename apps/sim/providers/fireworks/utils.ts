/**
 * Wire model names for the static hosted Fireworks catalog entries. Catalog ids are the short `fireworks/<name>` form; the
 * Fireworks API requires the full serverless resource path. User-configured
 * dynamic ids are sent verbatim after prefix-stripping, exactly as before —
 * only ids in this map are rewritten.
 */
const FIREWORKS_WIRE_NAMES: Record<string, string> = {
  'minimax-m3.1-flash': 'accounts/fireworks/models/minimax-m3p1-flash',
  'hy4-flash': 'accounts/fireworks/models/hy4-flash',
  'deepseek-v4.1-flash-1017': 'accounts/fireworks/models/deepseek-v4p1-flash-1017',
  'deepseek-v4.1-flash': 'accounts/fireworks/models/deepseek-v4p1-flash',
  'glm-5.3-flash': 'accounts/fireworks/models/glm-5p3-flash',
  'glm-5.3': 'accounts/fireworks/models/glm-5p3',
  'glm-5.2': 'accounts/fireworks/models/glm-5p2',
  'kimi-k3.1-pro': 'accounts/fireworks/models/kimi-k3p1-pro',
  'kimi-k3': 'accounts/fireworks/models/kimi-k3',
}

/**
 * Resolves the wire model name Fireworks expects from a prefix-stripped
 * catalog id.
 */
export function resolveFireworksWireModel(strippedModel: string): string {
  return FIREWORKS_WIRE_NAMES[strippedModel] ?? strippedModel
}
