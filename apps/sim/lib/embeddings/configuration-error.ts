import { OrchestrationError } from '@/lib/core/orchestration/types'

/** Safe deployment capability failure, separate from absent results or caller permissions. */
export class EmbeddingConfigurationError extends OrchestrationError {
  readonly capability = 'semantic_retrieval'
  readonly reason: 'provider_not_configured' | 'provider_not_allowed' = 'provider_not_configured'
  readonly retryable = false
  readonly recovery: string =
    'Configure an embedding provider, or read authorized original documents directly.'

  constructor(
    message = 'Semantic retrieval is unavailable because its embedding provider is not configured.'
  ) {
    super('conflict', message)
    this.name = 'EmbeddingConfigurationError'
  }
}

/**
 * The deployment's `ALLOWED_MODEL_PROVIDERS` refuses the embedding provider: a policy the operator
 * set, not missing setup, so it carries its own reason and recovery. Still an
 * {@link EmbeddingConfigurationError}, so every caller that degrades on one degrades on this too.
 */
export class EmbeddingProviderNotAllowedError extends EmbeddingConfigurationError {
  override readonly reason = 'provider_not_allowed'
  override readonly recovery =
    'Ask an administrator to add the provider to ALLOWED_MODEL_PROVIDERS, or read authorized original documents directly.'

  constructor(provider: string, allowlistId: string) {
    super(
      `Embeddings from ${provider} are unavailable because this deployment's ALLOWED_MODEL_PROVIDERS does not include ${allowlistId}.`
    )
    this.name = 'EmbeddingProviderNotAllowedError'
  }
}
