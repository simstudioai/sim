import { ChartBarIcon } from '@/components/icons'
import { getModelFallbackSubBlock, MODEL_FALLBACK_INPUTS } from '@/blocks/model-fallbacks'
import { MODEL_PROVIDER_ACCESS_IDS } from '@/blocks/model-provider-access'
import type { BlockConfig } from '@/blocks/types'
import {
  BEDROCK_SAVED_CREDENTIAL_INPUTS,
  getDecisionModelOptions,
  getProviderCredentialSubBlocks,
  PROVIDER_CREDENTIAL_INPUTS,
  resolveModelProviderId,
} from '@/blocks/utils'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { getEvaluationModels } from '@/providers/models'

const EVALUATION_MODELS = getEvaluationModels()

export const EvaluatorBlock: BlockConfig = {
  type: 'evaluator',
  name: 'Evaluator',
  description: 'Evaluate content',
  longDescription:
    'This is a core workflow block. Assess content against metrics you define: described score levels, pass/fail checks, or labels, each with an optional passing rule and an optional reference answer to compare against. Works with chat models and decision models.',
  docsLink: 'https://docs.sim.ai/workflows/blocks/evaluator',
  category: 'blocks',
  bgColor: '#4D5FFF',
  icon: ChartBarIcon,
  canvasPresentation: {
    defaultTitle: 'Evaluator',
    sentences: {
      default: [
        { text: 'Score', field: 'content', core: true },
        { text: 'against', field: 'metrics' },
      ],
    },
  },
  subBlocks: [
    {
      id: 'metrics',
      title: 'Evaluation Metrics',
      type: 'eval-input',
      required: true,
    },
    {
      id: 'content',
      title: 'Content',
      type: 'long-input',
      placeholder: 'Enter the content to evaluate',
      required: true,
    },
    {
      id: 'reference',
      title: 'Reference',
      type: 'long-input',
      placeholder: 'Expected answer to compare the content against (optional)',
    },
    {
      id: 'model',
      title: 'Model',
      type: 'combobox',
      placeholder: 'Type or select a model...',
      required: true,
      defaultValue: DEFAULT_BLOCK_MODEL,
      options: getDecisionModelOptions,
    },
    ...getProviderCredentialSubBlocks({ bedrockSavedCredential: true }),
    {
      id: 'reasons',
      title: 'Reasons',
      type: 'switch',
      description: 'Return a one-sentence reason for each metric. Decision models give none.',
      defaultValue: false,
      condition: { field: 'model', value: EVALUATION_MODELS, not: true },
    },
    {
      ...getModelFallbackSubBlock(),
      condition: { field: 'model', value: EVALUATION_MODELS, not: true },
    },
  ],
  tools: {
    access: [...MODEL_PROVIDER_ACCESS_IDS],
    config: {
      tool: (params: Record<string, any>) => resolveModelProviderId(params.model),
    },
  },
  inputs: {
    metrics: {
      type: 'json',
      description:
        'Metrics to evaluate. Give each a type: score (2–10 described levels), passfail, or label. Untyped metrics with a numeric range are the legacy form.',
      schema: {
        type: 'array',
        properties: {},
        items: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description:
                'Output name, read at <evaluator.NAME_LOWERCASED>; not content, model, tokens, cost, passed or results',
            },
            description: { type: 'string', description: 'What the metric measures' },
            type: {
              type: 'string',
              enum: ['score', 'passfail', 'label'],
              description: 'Omit only for a legacy range metric',
            },
            levels: {
              type: 'array',
              items: { type: 'string' },
              description: 'score: 2–10 level descriptions, lowest first; the score is 1 to N',
            },
            minScore: { type: 'number', description: 'score: lowest level number that passes' },
            minProbability: {
              type: 'number',
              description: 'passfail: probability of a pass needed to pass (default 0.5)',
            },
            labels: {
              type: 'array',
              items: { type: 'string' },
              description: 'label: the labels the model picks one of',
            },
            passLabels: {
              type: 'array',
              items: { type: 'string' },
              description: 'label: the labels that pass',
            },
            range: {
              type: 'object',
              properties: { min: { type: 'number' }, max: { type: 'number' } },
              description: 'Legacy untyped metric: numeric score range',
            },
          },
          required: ['name'],
        },
      },
    },
    content: { type: 'string', description: 'Content to evaluate' },
    reference: {
      type: 'string',
      description: 'Expected answer the content is compared against',
    },
    model: { type: 'string', description: 'AI model to use' },
    reasons: {
      type: 'boolean',
      description: 'Return a one-sentence reason per metric (chat models only)',
    },
    ...PROVIDER_CREDENTIAL_INPUTS,
    ...BEDROCK_SAVED_CREDENTIAL_INPUTS,
    ...MODEL_FALLBACK_INPUTS,
  },
  outputs: {
    content: { type: 'string', description: 'The content that was evaluated' },
    model: { type: 'string', description: 'Model used' },
    tokens: { type: 'json', description: 'Token usage' },
    cost: { type: 'json', description: 'Cost information' },
    passed: {
      type: 'boolean',
      description: 'Whether every metric with a passing rule passed',
    },
    results: {
      type: 'json',
      description:
        'Each metric by lowercased name: score, label, passed, confidence, probabilities, reason',
    },
  },
}
