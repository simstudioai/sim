import { createLogger } from '@sim/logger'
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
import type { SpeakerName } from '@/lib/meetings/speakers'
import { SummaryError } from '@/lib/meetings/summary/errors'
import {
  applyNames,
  hasUnnamedVoice,
  namesSchema,
  REPLY_MAX_LINES,
  verifyNames,
} from '@/lib/meetings/summary/names'
import {
  COMBINE_SYSTEM_PROMPT,
  combinePrompt,
  DRAFT_SYSTEM_PROMPT,
  draftPrompt,
  formatLine,
  formatNamingLines,
  NAMES_SYSTEM_PROMPT,
  namesPrompt,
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

const logger = createLogger('MeetingSummaryWrite')

/** Includes thinking. A three-hour meeting's notes take a fifth of it. */
const MAX_OUTPUT_TOKENS = 20_000
const CHARS_PER_TOKEN = 4
const CHUNK_MAX_CHARS = 60_000 * CHARS_PER_TOKEN
/**
 * Naming the voices gives up after this, leaving them as they are; the caller's time allows for
 * it on top of the summary's own.
 */
export const NAMING_TIMEOUT_MS = 30_000
/** The structured answers asked for, by the name the provider is given for each. */
const SUMMARY = { name: 'meeting_summary', schema: summarySchema }
const NAMES = { name: 'meeting_speakers', schema: namesSchema }

export interface WrittenSummary {
  /** What to call a meeting nobody named. Empty when the model gave none. */
  title: string
  gist: string
  body: string
  model: string
  /**
   * What the voices nobody named are called, as the transcript proves it, to replace every name
   * inferred before; null leaves the names as they are.
   */
  speakerNames: SpeakerName[] | null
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

/** What one model call needs: the model, and how to stop it and meter it. */
type ModelCall = Pick<SummaryServices, 'signal' | 'onUsage'> & { target: SummaryModel }

/** The model a summary runs on, with the credentials and output budget for it. */
export interface SummaryModel {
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
  { name, schema }: { name: string; schema: z.ZodType<T> },
  systemPrompt: string,
  prompt: string,
  { signal, onUsage, target }: ModelCall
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
    responseFormat: { name, schema: jsonSchema, strict: true },
    thinkingLevel: 'low',
    maxTokens: target.maxTokens,
    abortSignal: signal,
  })
  if (response instanceof ReadableStream || 'stream' in response)
    throw new Error('Expected a complete answer, not a stream')
  await onUsage(call, response, target.isBYOK)
  const answer = schema.safeParse(parseJson(response.content))
  if (!answer.success) {
    throw new SummaryError('invalid_output', 'The model did not answer in the format asked for')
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

/**
 * Lines of a transcript joined, in as few pieces as fit the limit, each piece after the first
 * starting with the last `overlap` lines of the one before.
 */
function chunkLines(texts: readonly string[], overlap = 0): string[] {
  const chunks: string[] = []
  let chunk: string[] = []
  let length = 0
  for (const text of texts) {
    if (chunk.length > overlap && length + text.length >= CHUNK_MAX_CHARS) {
      chunks.push(chunk.join('\n'))
      chunk = chunk.slice(chunk.length - overlap)
      length = chunk.reduce((total, each) => total + each.length + 1, 0)
    }
    chunk.push(text)
    length += text.length + 1
  }
  return chunk.length > 0 ? [...chunks, chunk.join('\n')] : chunks
}

async function answer(
  input: SummaryInput,
  services: SummaryServices & { target: SummaryModel }
): Promise<SummaryAnswer> {
  const chunks = chunkLines(input.lines.map((line) => formatLine(line, input.ownerName)))
  if (chunks.length === 1)
    return ask('draft', SUMMARY, DRAFT_SYSTEM_PROMPT, draftPrompt(input, chunks[0]), services)
  const parts = await Promise.all(
    chunks.map((chunk, index) =>
      ask(
        `part-${index + 1}`,
        SUMMARY,
        DRAFT_SYSTEM_PROMPT,
        draftPrompt(input, chunk, { number: index + 1, of: chunks.length }),
        services
      )
    )
  )
  return ask('combine', SUMMARY, COMBINE_SYSTEM_PROMPT, combinePrompt(input, parts), services)
}

/**
 * What the voices nobody named are called: one pass over the whole conversation proposes names
 * with the lines that show them, and {@link verifyNames} keeps those the lines prove. Null when
 * there is nobody to name or the pass failed, which leaves the names as they are.
 */
export async function proveSpeakerNames(
  input: SummaryInput,
  services: ModelCall
): Promise<SpeakerName[] | null> {
  if (!hasUnnamedVoice(input.lines, input.givenNames)) return null
  // One part failing fails the pass, so the parts still asking are stopped with it.
  const failed = new AbortController()
  const signal = AbortSignal.any([
    services.signal,
    AbortSignal.timeout(NAMING_TIMEOUT_MS),
    failed.signal,
  ])
  // Parts share the lines an answer may come within, so a name said at the end of one is checked.
  const chunks = chunkLines(formatNamingLines(input), REPLY_MAX_LINES)
  try {
    const answers = await Promise.all(
      chunks.map((chunk, index) => {
        const part = chunks.length > 1 ? { number: index + 1, of: chunks.length } : undefined
        return ask(
          part ? `speakers-part-${part.number}` : 'speakers',
          NAMES,
          NAMES_SYSTEM_PROMPT,
          namesPrompt(input, chunk, part),
          { ...services, signal }
        ).catch((error: unknown) => {
          failed.abort()
          throw error
        })
      })
    )
    return verifyNames(
      answers.flatMap(({ voices }) => voices),
      input
    )
  } catch (error) {
    logger.warn('Could not name the voices; they keep the names they had', {
      error: getErrorMessage(error),
    })
    return null
  }
}

/** Writes a meeting's summary. */
export async function writeSummary(
  input: SummaryInput,
  services: SummaryServices
): Promise<WrittenSummary> {
  const target = await selectSummaryModel(services)
  try {
    const speakerNames = await proveSpeakerNames(input, { ...services, target })
    const named = speakerNames
      ? { ...input, lines: applyNames(input.lines, input.givenNames, speakerNames) }
      : input
    const summary = renderSummary(await answer(named, { ...services, target }), named)
    return { ...summary, model: target.model, speakerNames }
  } catch (error) {
    if (isCredentialRefusal(error, target))
      throw new SummaryError('model_unavailable', getErrorMessage(error))
    throw error
  }
}
