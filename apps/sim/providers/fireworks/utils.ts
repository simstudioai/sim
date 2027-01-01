/**
 * Wire model names for the static hosted Fireworks catalog entries. Catalog
 * ids are the short `fireworks/<name>` form; the Fireworks API requires the
 * full serverless resource path. User-configured dynamic ids are sent verbatim
 * after prefix-stripping; only ids in this map are rewritten.
 */
const FIREWORKS_WIRE_NAMES: Record<string, string> = {
  'nemotron-3.5-super-vl': 'accounts/fireworks/models/nemotron-3p5-super-vl',
  'kimi-k3.2-flash': 'accounts/fireworks/models/kimi-k3p2-flash',
  'glm-5.4': 'accounts/fireworks/models/glm-5p4',
  'inkling-2-mini': 'accounts/fireworks/models/inkling-2-mini',
  'inkling-2-small': 'accounts/fireworks/models/inkling-2-small',
  'deepseek-v4.1-flash-1214': 'accounts/fireworks/models/deepseek-v4p1-flash-1214',
  'minimax-m4': 'accounts/fireworks/models/minimax-m4',
  'qwen4-max': 'accounts/fireworks/models/qwen4-max',
  'muse-spark-open': 'accounts/fireworks/models/muse-spark-open',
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

const CATALOG_NAMES_BY_WIRE_NAME: ReadonlyMap<string, string> = new Map(
  Object.entries(FIREWORKS_WIRE_NAMES).map(([catalogName, wireName]) => [wireName, catalogName])
)

/**
 * The model id Sim lists for a model the Fireworks API names `wireName`: the static catalog's
 * short `fireworks/<name>` id when the catalog covers it, so a discovered model and its catalog
 * entry list once; otherwise the provider-prefixed wire name.
 */
export function toFireworksCatalogModelId(wireName: string): string {
  return `fireworks/${CATALOG_NAMES_BY_WIRE_NAME.get(wireName) ?? wireName}`
}
