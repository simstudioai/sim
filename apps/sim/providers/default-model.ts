/**
 * The built-in default model: what the agent, router and evaluator blocks declare, and what the
 * deployment runs when none is picked unless `DEFAULT_MODEL` names another
 * (`@/providers/deployment-default-model`). Kept dependency-free so static block definitions
 * can read it without loading the provider catalog.
 */
export const DEFAULT_BLOCK_MODEL = 'claude-sonnet-5-5'
