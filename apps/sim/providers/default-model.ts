/**
 * The built-in default model: what the agent, router and evaluator blocks declare, and what the
 * deployment runs when none is picked unless `DEFAULT_MODEL` names another
 * (`@/providers/deployment-default-model`). Kept dependency-free so static block definitions
 * can read it without loading the provider catalog.
 */
export const DEFAULT_BLOCK_MODEL = 'claude-sonnet-5-6'

/**
 * The model a Pi Coding Agent block declares and, where the deployment allows it, runs when none
 * is picked (`resolvePiDefaultModel` in `@/providers/deployment-default-model`).
 */
export const PI_DEFAULT_MODEL = 'claude-sonnet-4-6'

/**
 * Catalog models newer than Pi's pinned model catalog (`pi-model-catalog.generated.ts`), each
 * mapped to the newest model of the same line that catalog has. Pi runs the stand-in where it
 * would otherwise reach for the newer model: as its next default after {@link DEFAULT_BLOCK_MODEL},
 * and as a retired model's successor. Drop an entry once Pi's catalog lists the model.
 */
export const PI_STAND_IN_MODELS: Readonly<Record<string, string>> = {
  'claude-opus-5-6': 'claude-opus-5-5',
  'claude-sonnet-5-6': 'claude-sonnet-5-5',
}
