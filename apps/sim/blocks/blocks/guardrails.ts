import { ShieldCheckIcon } from '@/components/icons'
import { PII_ENTITY_GROUPS, PII_LANGUAGES } from '@/lib/guardrails/pii-entities'
import type { BlockConfig, SubBlockConfig } from '@/blocks/types'
import {
  BEDROCK_SAVED_CREDENTIAL_INPUTS,
  getModelOptions,
  getProviderCredentialSubBlocks,
  getSelectedBedrockCredential,
  PROVIDER_CREDENTIAL_INPUTS,
} from '@/blocks/utils'
import { findProviderFromModel } from '@/providers/models'
import type { ToolResponse } from '@/tools/types'

export interface GuardrailsResponse extends ToolResponse {
  output: {
    passed: boolean
    validationType: string
    input: string
    error?: string
    score?: number
    reasoning?: string
  }
}

const HALLUCINATION_CONDITION = { field: 'validationType', value: ['hallucination'] }

/**
 * Shows a provider credential field only for the hallucination check. The
 * field's own condition reads the block's values (the selected model, the AWS
 * authentication mode), so it is evaluated against them on every read rather
 * than once with none, which would hide the field whenever a model is chosen.
 */
function forHallucinationCheck(subBlock: SubBlockConfig): SubBlockConfig {
  const providerCondition = subBlock.condition
  return {
    ...subBlock,
    condition: (values?: Record<string, unknown>) => {
      const clause =
        typeof providerCondition === 'function' ? providerCondition(values) : providerCondition
      return clause ? { ...HALLUCINATION_CONDITION, and: clause } : HALLUCINATION_CONDITION
    },
    dependsOn: ['validationType'],
  }
}

export const GuardrailsBlock: BlockConfig = {
  type: 'guardrails',
  name: 'Guardrails',
  description: 'Validate content with guardrails',
  longDescription:
    'Validate content using guardrails. Check if content is valid JSON, matches a regex pattern, detect hallucinations using RAG + LLM scoring, or detect PII.',
  bestPractices: `
  - Reference block outputs using <blockName.output> syntax in the Content field
  - Use JSON validation to ensure structured output from LLMs before parsing
  - Use regex validation for format checking (emails, phone numbers, URLs, etc.)
  - Use hallucination check to validate LLM outputs against knowledge base content
  - Use PII detection to block or mask sensitive personal information
  - A failed check leaves through the error port, not the normal output: connect the error port to handle it (in workflow code, check.onError(handler)); the handler reads why as <guardrails.error>
  - Do not branch on <guardrails.passed> with a Condition: on a failed check the Condition never runs, and the run ends with no output
  - For hallucination check, access <guardrails.score> (0-10 confidence) and <guardrails.reasoning>
  - For PII detection, access <guardrails.detectedEntities> and <guardrails.maskedText>
  `,
  docsLink: 'https://docs.sim.ai/workflows/blocks/guardrails',
  category: 'blocks',
  bgColor: '#3D642D',
  icon: ShieldCheckIcon,
  canvasPresentation: {
    defaultTitle: 'Guardrails',
    sentences: {
      default: [
        {
          text: 'Validate content using',
          field: 'validationType',
          core: true,
        },
        { text: ', matching', field: 'regex' },
        { text: ', grounded in', field: 'knowledgeBaseId' },
      ],
    },
  },
  subBlocks: [
    {
      id: 'input',
      title: 'Content to Validate',
      type: 'long-input',
      placeholder: 'Enter content to validate',
      required: true,
    },
    {
      id: 'validationType',
      title: 'Validation Type',
      type: 'dropdown',
      required: true,
      options: [
        { label: 'Valid JSON', id: 'json' },
        { label: 'Regex Match', id: 'regex' },
        { label: 'Hallucination Check', id: 'hallucination' },
        { label: 'PII Detection', id: 'pii' },
      ],
      defaultValue: 'json',
    },
    {
      id: 'regex',
      title: 'Regex Pattern',
      type: 'short-input',
      placeholder: 'e.g., ^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$',
      required: true,
      condition: {
        field: 'validationType',
        value: ['regex'],
      },
      dependsOn: ['validationType'],
      wandConfig: {
        enabled: true,
        prompt: `Generate a regular expression pattern based on the user's description.
The regex should be:
- Valid RE2 syntax: no lookahead ((?=...), (?!...)), no lookbehind ((?<=...), (?<!...)),
  no backreferences (\\1), and no \\uXXXX escapes (use \\x41 or the literal character).
  Patterns are matched by a linear-time engine that does not implement these, and one
  that uses them fails every check. For "must NOT contain X", return the pattern for X:
  content without X then fails the check and leaves through the error port, so the allowed
  path continues from the error port, never from a Condition after this block (a failed
  check never reaches it). A Condition or Function block checking the content directly is
  the other way.
- Properly escaped for special characters
- Optimized for the use case

Common patterns:
- Email: ^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$
- Phone (US): ^\\+?1?[-.\\s]?\\(?\\d{3}\\)?[-.\\s]?\\d{3}[-.\\s]?\\d{4}$
- URL: ^https?:\\/\\/[\\w\\-]+(\\.[\\w\\-]+)+[/#?]?.*$
- Date (YYYY-MM-DD): ^\\d{4}-\\d{2}-\\d{2}$
- UUID: ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$
- IP Address: ^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$

Examples:
- "validate email" -> ^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$
- "check for numbers only" -> ^\\d+$
- "alphanumeric with underscores" -> ^[a-zA-Z0-9_]+$

Return ONLY the regex pattern - no explanations, no quotes, no forward slashes, no extra text.`,
        placeholder: 'Describe the pattern you want to match...',
      },
    },
    {
      id: 'knowledgeBaseId',
      title: 'Knowledge Base',
      type: 'knowledge-base-selector',
      placeholder: 'Select knowledge base',
      multiSelect: false,
      required: true,
      condition: {
        field: 'validationType',
        value: ['hallucination'],
      },
      dependsOn: ['validationType'],
    },
    {
      id: 'model',
      title: 'Model',
      type: 'combobox',
      placeholder: 'Type or select a model...',
      required: true,
      options: getModelOptions,
      condition: {
        field: 'validationType',
        value: ['hallucination'],
      },
      dependsOn: ['validationType'],
    },
    {
      id: 'threshold',
      title: 'Confidence',
      type: 'slider',
      min: 0,
      max: 10,
      step: 1,
      defaultValue: 3,
      condition: {
        field: 'validationType',
        value: ['hallucination'],
      },
      dependsOn: ['validationType'],
    },
    {
      id: 'topK',
      title: 'Number of Chunks to Retrieve',
      type: 'slider',
      min: 1,
      max: 20,
      step: 1,
      defaultValue: 5,
      mode: 'advanced',
      condition: {
        field: 'validationType',
        value: ['hallucination'],
      },
      dependsOn: ['validationType'],
    },
    ...getProviderCredentialSubBlocks({ bedrockSavedCredential: true }).map(forHallucinationCheck),
    {
      id: 'piiEntityTypes',
      title: 'PII Types to Detect',
      type: 'grouped-checkbox-list',
      maxHeight: 400,
      // Driven by the shared catalog (includes VIN and custom recognizers) so the
      // block and the Data Retention settings never drift.
      options: PII_ENTITY_GROUPS.flatMap((group) =>
        group.entities.map((entity) => ({
          label: entity.label,
          id: entity.value,
          group: group.label,
        }))
      ),
      condition: {
        field: 'validationType',
        value: ['pii'],
      },
      dependsOn: ['validationType'],
    },
    {
      id: 'piiMode',
      title: 'Action',
      type: 'dropdown',
      required: true,
      options: [
        { label: 'Block Request', id: 'block' },
        { label: 'Mask PII', id: 'mask' },
      ],
      defaultValue: 'block',
      condition: {
        field: 'validationType',
        value: ['pii'],
      },
      dependsOn: ['validationType'],
    },
    {
      id: 'piiLanguage',
      title: 'Language',
      type: 'dropdown',
      options: PII_LANGUAGES.map((language) => ({ label: language.label, id: language.value })),
      defaultValue: 'en',
      condition: {
        field: 'validationType',
        value: ['pii'],
      },
      dependsOn: ['validationType'],
    },
    {
      id: 'piiCustomPatterns',
      title: 'Custom Patterns',
      type: 'table',
      columns: ['Name', 'Pattern', 'Replacement'],
      condition: {
        field: 'validationType',
        value: ['pii'],
      },
      dependsOn: ['validationType'],
    },
  ],
  tools: {
    access: ['guardrails_validate'],
    config: {
      tool: () => 'guardrails_validate',
      params: (params: Record<string, unknown>) => ({
        bedrockCredential:
          params.validationType === 'hallucination' &&
          typeof params.model === 'string' &&
          findProviderFromModel(params.model.trim()) === 'bedrock'
            ? getSelectedBedrockCredential(params)
            : undefined,
      }),
    },
  },
  inputs: {
    input: {
      type: 'string',
      description: 'Content to validate (automatically receives input from wired block)',
    },
    validationType: {
      type: 'string',
      description: 'Type of validation to perform (json, regex, hallucination, or pii)',
    },
    regex: {
      type: 'string',
      description: 'Regex pattern for regex validation',
    },
    knowledgeBaseId: {
      type: 'string',
      description: 'Knowledge base ID for hallucination check',
    },
    threshold: {
      type: 'string',
      description: 'Confidence threshold (0-10 scale, default: 3, scores below fail)',
    },
    topK: {
      type: 'string',
      description: 'Number of chunks to retrieve from knowledge base (default: 5)',
    },
    model: {
      type: 'string',
      description: 'LLM model for hallucination scoring (default: gpt-4o-mini)',
    },
    ...PROVIDER_CREDENTIAL_INPUTS,
    ...BEDROCK_SAVED_CREDENTIAL_INPUTS,
    piiEntityTypes: {
      type: 'json',
      description: 'PII entity types to detect (array of strings, empty = detect all)',
    },
    piiMode: {
      type: 'string',
      description: 'PII action mode: block or mask',
    },
    piiLanguage: {
      type: 'string',
      description: 'Language for PII detection (default: en)',
    },
    piiCustomPatterns: {
      type: 'json',
      description: 'Custom regex patterns to detect and replace (name, pattern, replacement rows)',
    },
  },
  outputs: {
    input: {
      type: 'string',
      description: 'Original input that was validated',
    },
    maskedText: {
      type: 'string',
      description: 'Text with PII masked (only for PII detection in mask mode)',
    },
    validationType: {
      type: 'string',
      description: 'Type of validation performed',
    },
    passed: {
      type: 'boolean',
      description:
        'Whether validation passed. A failed check leaves through the error port, so the normal output only sees true',
    },
    score: {
      type: 'number',
      description:
        'Confidence score (0-10, 0=hallucination, 10=grounded, only for hallucination check)',
    },
    reasoning: {
      type: 'string',
      description: 'Reasoning for confidence score (only for hallucination check)',
    },
    detectedEntities: {
      type: 'array',
      description: 'Detected PII entities (only for PII detection)',
    },
    error: {
      type: 'string',
      description:
        'Why validation failed, read by the block connected to the error port (onError in workflow code)',
    },
  },
}
