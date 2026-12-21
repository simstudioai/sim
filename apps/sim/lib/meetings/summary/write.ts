import { findCause, getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { z } from 'zod'
import { getApiKeyWithBYOK } from '@/lib/api-key/byok'
import { HostedKeyRequiresPaidPlanError } from '@/lib/billing/core/hosted-key-access'
import type { UsageUpgradePayer } from '@/lib/billing/usage-upgrade'
import { getRotatingApiKey, hasRotatingApiKey } from '@/lib/core/config/api-keys'
import { isHosted } from '@/lib/core/config/env-flags'
import { hostedKeyPool } from '@/lib/core/config/key-pool'
import { UserFailure } from '@/lib/core/errors/user-failure'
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
import { resolveDeploymentDefaultModel } from '@/providers/deployment-default-model'
import { isProviderKeyRejection } from '@/providers/key-rejection'
import { getMaxOutputTokensForModel } from '@/providers/models'
import type { ProviderResponse } from '@/providers/types'
import { getProviderFromModel } from '@/providers/utils'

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
  /** The meeting's organization, whose own keys are used first. */
  organizationId: string
  /** Who pays, which decides whether Sim's hosted key may be used. */
  payer: UsageUpgradePayer
  signal: AbortSignal
  /**
   * Called after every model call that answered, whether or not the answer was any use, with what
   * the call was for and whether the organization's own key paid for it.
   */
  onUsage: (call: string, response: ProviderResponse, isBYOK: boolean) => Promise<void>
}

/** The model a summary runs on, with the credentials and output budget for it. */
interface SummaryModel {
  model: string
  provider: string
  apiKey: string
  isBYOK: boolean
  maxTokens: number
}

/**
 * The deployment's default model, as the Agent block and wand run it: the organization's own key,
 * then Sim's hosted key where the payer may use it, then the deployment's own credentials. Never
 * another model: without credentials for this one, the transcript is sent nowhere.
 */
async function selectSummaryModel({
  organizationId,
  payer,
  signal,
}: SummaryServices): Promise<SummaryModel> {
  const model = resolveDeploymentDefaultModel()
  let provider: string
  try {
    provider = getProviderFromModel(model)
  } catch (error) {
    throw new SummaryError('model_unavailable', getErrorMessage(error))
  }
  const pool = hostedKeyPool(provider)
  const platformKey = !isHosted && hasRotatingApiKey(pool) ? getRotatingApiKey(pool) : undefined
  try {
    const key = await getApiKeyWithBYOK(
      provider,
      model,
      { organizationId },
      platformKey,
      signal,
      payer
    )
    // A saved key's own server reaches the provider only through a workspace, which a meeting
    // lacks, so the call runs on the deployment's settings, as any call without a workspace does.
    const { apiKey, isBYOK } = key.baseUrl ? { apiKey: platformKey ?? '', isBYOK: false } : key
    return {
      model,
      provider,
      apiKey,
      isBYOK,
      maxTokens: Math.min(MAX_OUTPUT_TOKENS, getMaxOutputTokensForModel(model)),
    }
  } catch (error) {
    if (error instanceof HostedKeyRequiresPaidPlanError)
      throw new SummaryError('usage_limit', error.message)
    if (error instanceof UserFailure) throw new SummaryError('model_unavailable', error.message)
    throw error
  }
}

/** AWS errors meaning the credentials could not sign or were refused. */
const AWS_CREDENTIAL_FAILURES = new Set([
  'CredentialsProviderError',
  'UnrecognizedClientException',
  'InvalidSignatureException',
  'ExpiredTokenException',
  'AccessDeniedException',
])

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

/**
 * Whether the credentials were refused, or the provider layer could not find any it may use, in a
 * way trying again cannot help. A refusal of Sim's own hosted key (a billing hold, a revoked pool
 * key) is Sim's to fix, so it is left to be tried again.
 */
function isCredentialRefusal(error: unknown, target: SummaryModel): boolean {
  return (
    error instanceof UserFailure ||
    isAwsCredentialFailure(error) ||
    ((target.isBYOK || !isHosted) && isProviderKeyRejection(error))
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
  // Strict structured output (OpenAI, Azure OpenAI) refuses a `default` keyword; the parse below still applies the defaults.
  const { $schema: _draft, ...jsonSchema } = z.toJSONSchema(schema, {
    override: ({ jsonSchema: node }) => {
      node.default = undefined
    },
  })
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
  await onUsage(call, response, target.isBYOK)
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
  const target = await selectSummaryModel(services)
  try {
    const summary = renderSummary(await answer(input, { ...services, target }), input)
    return { ...summary, model: target.model }
  } catch (error) {
    if (isCredentialRefusal(error, target))
      throw new SummaryError('model_unavailable', getErrorMessage(error))
    throw error
  }
}
