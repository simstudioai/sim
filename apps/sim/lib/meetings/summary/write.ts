import { createLogger } from '@sim/logger'
import { findCause } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { z } from 'zod'
import { getRotatingApiKey, hasRotatingApiKey } from '@/lib/core/config/api-keys'
import { isBedrockDeploymentCredentialsEnabled } from '@/lib/core/config/env-flags'
import { hostedKeyPool } from '@/lib/core/config/key-pool'
import { isModelProviderHidden } from '@/lib/core/config/model-providers'
import { SummaryError } from '@/lib/meetings/summary/errors'
import {
  COMBINE_SYSTEM_PROMPT,
  combinePrompt,
  DRAFT_SYSTEM_PROMPT,
  draftPrompt,
  formatLine,
  type SummaryInput,
} from '@/lib/meetings/summary/prompt'
import { renderSummary } from '@/lib/meetings/summary/render'
import { type SummaryAnswer, summarySchema } from '@/lib/meetings/summary/schema'
import { executeProviderRequest } from '@/providers'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { resolveDeploymentDefaultModel } from '@/providers/deployment-default-model'
import { findProviderFromModel, getMaxOutputTokensForModel } from '@/providers/models'
import type { ProviderResponse } from '@/providers/types'
import { getProviderFromModel } from '@/providers/utils'

const logger = createLogger('MeetingSummaryWriter')

/** Includes thinking. A three-hour meeting's notes take a fifth of it. */
const MAX_OUTPUT_TOKENS = 20_000
const CHARS_PER_TOKEN = 4
const CHUNK_MAX_CHARS = 60_000 * CHARS_PER_TOKEN

export interface WrittenSummary {
  /** What to call a meeting nobody named. Empty when the model gave none. */
  title: string
  gist: string
  body: string
  model: string
}

interface SummaryServices {
  signal: AbortSignal
  /**
   * Called after every model call that answered, whether or not the answer was any use, with what
   * the call was for.
   */
  onUsage: (call: string, response: ProviderResponse) => Promise<void>
}

/** The model a summary runs on, with the credentials and output budget for it. */
interface SummaryModel {
  model: string
  provider: string
  /** Absent for Bedrock, which signs with the deployment's AWS credential chain. */
  apiKey?: string
  maxTokens: number
}

function summaryModelFor(model: string, apiKey: string | undefined): SummaryModel {
  return {
    model,
    provider: getProviderFromModel(model),
    apiKey,
    maxTokens: Math.min(MAX_OUTPUT_TOKENS, getMaxOutputTokensForModel(model)),
  }
}

/**
 * The deployment's default model when this path can sign for it: a platform key pool that
 * holds a key (Google's pool is `gemini`), or Bedrock on the deployment's AWS credentials where
 * `BEDROCK_USE_DEPLOYMENT_CREDENTIALS` lends them. Otherwise the built-in default on its own
 * platform key, as summaries ran before `DEFAULT_MODEL`, unless the deployment hides that
 * model's provider: the transcript is then sent nowhere and the summary fails.
 */
function selectSummaryModel(): SummaryModel {
  const configured = resolveDeploymentDefaultModel()
  if (configured !== DEFAULT_BLOCK_MODEL) {
    const provider = getProviderFromModel(configured)
    if (provider === 'bedrock' && isBedrockDeploymentCredentialsEnabled) {
      return summaryModelFor(configured, undefined)
    }
    const pool = hostedKeyPool(provider)
    if (hasRotatingApiKey(pool)) return summaryModelFor(configured, getRotatingApiKey(pool))
  }
  if (isBuiltInModelRefused()) {
    throw new Error(
      `Meeting summaries have no model to run on: this deployment has no usable credentials for ${configured}, or does not allow it, and its ALLOWED_MODEL_PROVIDERS or BLACKLISTED_PROVIDERS refuses the built-in ${DEFAULT_BLOCK_MODEL}. Set DEFAULT_MODEL to a model of an allowed provider that has a platform key, or to a Bedrock model with BEDROCK_USE_DEPLOYMENT_CREDENTIALS=true.`
    )
  }
  return builtInSummaryModel()
}

/** Whether the deployment hides the built-in default's provider, so no summary may fall back to it. */
function isBuiltInModelRefused(): boolean {
  const provider = findProviderFromModel(DEFAULT_BLOCK_MODEL)
  return provider !== null && isModelProviderHidden(provider)
}

/** The built-in default on its own platform key, as summaries ran before `DEFAULT_MODEL`. */
function builtInSummaryModel(): SummaryModel {
  return summaryModelFor(
    DEFAULT_BLOCK_MODEL,
    getRotatingApiKey(getProviderFromModel(DEFAULT_BLOCK_MODEL))
  )
}

/** AWS errors meaning the deployment's credentials could not sign or were refused. */
const AWS_CREDENTIAL_FAILURES = new Set([
  'CredentialsProviderError',
  'UnrecognizedClientException',
  'InvalidSignatureException',
  'ExpiredTokenException',
  'AccessDeniedException',
])

/**
 * Whether a Bedrock call failed because the deployment's AWS credentials could not sign it or
 * were refused (401/403), rather than for anything a retry on the same model could fix.
 */
function isAwsCredentialFailure(error: unknown): boolean {
  return (
    findCause(
      error,
      (value): value is Error =>
        value instanceof Error &&
        (AWS_CREDENTIAL_FAILURES.has(value.name) ||
          ('$metadata' in value &&
            isRecordLike(value.$metadata) &&
            (value.$metadata.httpStatusCode === 401 || value.$metadata.httpStatusCode === 403)))
    ) !== undefined
  )
}

/** One answer from the model. It is given no tools, so nothing said in a meeting can make it act. */
async function ask<T>(
  call: string,
  schema: z.ZodType<T>,
  systemPrompt: string,
  prompt: string,
  { signal, onUsage, target }: SummaryServices & { target: SummaryModel }
): Promise<T> {
  const { $schema: _draft, ...jsonSchema } = z.toJSONSchema(schema)
  const response = await executeProviderRequest(target.provider, {
    model: target.model,
    apiKey: target.apiKey,
    systemPrompt,
    messages: [{ role: 'user', content: prompt }],
    responseFormat: { name: 'meeting_summary', schema: jsonSchema, strict: true },
    thinkingLevel: 'low',
    maxTokens: target.maxTokens,
    abortSignal: signal,
  })
  if (response instanceof ReadableStream || 'stream' in response)
    throw new Error('Expected a complete answer, not a stream')
  await onUsage(call, response)
  const answer = schema.safeParse(parseJson(response.content))
  if (!answer.success) {
    throw new SummaryError('invalid_output', 'The model did not answer in the summary format')
  }
  return answer.data
}

/** Undefined for text that is not JSON; the parser's own error would quote the meeting. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** The transcript as text, in as few pieces as fit the limit. */
function chunkTranscript({ lines, ownerName }: SummaryInput): string[] {
  const chunks: string[] = []
  let chunk = ''
  for (const line of lines) {
    const text = formatLine(line, ownerName)
    if (chunk && chunk.length + text.length >= CHUNK_MAX_CHARS) {
      chunks.push(chunk)
      chunk = ''
    }
    chunk = chunk ? `${chunk}\n${text}` : text
  }
  return chunk ? [...chunks, chunk] : chunks
}

async function answer(
  input: SummaryInput,
  services: SummaryServices & { target: SummaryModel }
): Promise<SummaryAnswer> {
  const chunks = chunkTranscript(input)
  if (chunks.length === 1)
    return ask('draft', summarySchema, DRAFT_SYSTEM_PROMPT, draftPrompt(input, chunks[0]), services)
  const parts = await Promise.all(
    chunks.map((chunk, index) =>
      ask(
        `part-${index + 1}`,
        summarySchema,
        DRAFT_SYSTEM_PROMPT,
        draftPrompt(input, chunk, { number: index + 1, of: chunks.length }),
        services
      )
    )
  )
  return ask('combine', summarySchema, COMBINE_SYSTEM_PROMPT, combinePrompt(input, parts), services)
}

/** Writes a meeting's summary. */
export async function writeSummary(
  input: SummaryInput,
  services: SummaryServices
): Promise<WrittenSummary> {
  const target = selectSummaryModel()
  try {
    const summary = renderSummary(await answer(input, { ...services, target }), input)
    return { ...summary, model: target.model }
  } catch (error) {
    /**
     * Lending is the operator's statement that the deployment can sign for Bedrock; when its
     * credentials cannot (a missing role, no model access), the summary still gets written on
     * the built-in model, where the deployment allows its provider. Any other failure is the
     * summary's own and is not retried elsewhere.
     */
    if (target.provider !== 'bedrock' || !isAwsCredentialFailure(error)) throw error
    if (isBuiltInModelRefused()) throw error
    logger.warn('Bedrock default model could not sign with the deployment credentials', {
      model: target.model,
    })
    const fallback = builtInSummaryModel()
    const summary = renderSummary(await answer(input, { ...services, target: fallback }), input)
    return { ...summary, model: fallback.model }
  }
}
