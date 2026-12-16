/**
 * Type definitions for tokenization functionality
 */

export interface TokenEstimate {
  /** Estimated number of tokens */
  count: number
  /** Confidence level of the estimation */
  confidence: 'high' | 'medium' | 'low'
  /** Provider used for estimation */
  provider: string
  /** Method used for estimation */
  method: 'precise' | 'heuristic' | 'fallback'
}

export interface TokenUsage {
  /** Number of input tokens */
  input: number
  /** Number of output tokens */
  output: number
  /** Total number of tokens */
  total: number
}

export interface CostBreakdown {
  /** Input cost in USD */
  input: number
  /** Output cost in USD */
  output: number
  /** Total cost in USD */
  total: number
}

export interface StreamingCostResult {
  /** Token usage breakdown */
  tokens: TokenUsage
  /** Cost breakdown */
  cost: CostBreakdown
  /** Model used for calculation */
  model: string
  /** Provider ID */
  provider: string
  /** Estimation method used */
  method: 'tokenization' | 'provider_response'
}

export interface ProviderTokenizationConfig {
  /** Average characters per token for this provider */
  avgCharsPerToken: number
  /** Confidence level for this provider's estimation */
  confidence: TokenEstimate['confidence']
  /** Supported token estimation methods */
  supportedMethods: TokenEstimate['method'][]
}
