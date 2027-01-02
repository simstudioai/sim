import { isRecordLike } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { describeExpensifyError } from '@/tools/expensify/errors'
import type { ExpensifyAuthParams } from '@/tools/expensify/types'
import { parseJsonParam } from '@/tools/shared/json-param'
import { splitList } from '@/tools/shared/list'
import type { OAuthConfig, ToolConfig, ToolRetryConfig } from '@/tools/types'

/**
 * How an Expensify Integration Server call is built and read. Every job is one form-encoded POST
 * to the same URL, with the job described as JSON in `requestJobDescription` and the partner
 * credentials inside it. Expensify answers HTTP 200 even for a failed job and reports the outcome
 * in the body's `responseCode`.
 * https://integrations.expensify.com/Integration-Server/doc/#request-format
 */

export const EXPENSIFY_API_URL =
  'https://integrations.expensify.com/Integration-Server/ExpensifyIntegrations'

export const EXPENSIFY_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Partner user secret from the selected Expensify credential',
  },
  providerWorkspaceId: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Partner user ID from the selected Expensify credential',
  },
} as const satisfies ToolConfig['params']

/** The `tools/error-extractors` entry that reads Expensify's replies. */
export const EXPENSIFY_ERROR_EXTRACTOR = ErrorExtractorId.EXPENSIFY_ERRORS

export const EXPENSIFY_OAUTH = {
  required: true,
  provider: 'expensify',
  credentialKind: 'service-account',
  authoritativeParams: ['providerWorkspaceId'],
} as const satisfies OAuthConfig

/** Expensify's rate limit is 5 requests every 10 seconds and 20 every minute. */
const EXPENSIFY_READ_RETRY = {
  enabled: true,
  maxRetries: 2,
  initialDelayMs: 2000,
  maxDelayMs: 10000,
} as const satisfies ToolRetryConfig

/** The partner credentials travel in the body, which is never replayed to another origin. */
const EXPENSIFY_REDIRECT_POLICY = () =>
  ({ mode: 'standard', sendCredentialsOnCrossOriginRedirect: false }) as const

/** Longest template Sim sends; the documented examples are a few hundred characters. */
const MAX_TEMPLATE_LENGTH = 100_000

/**
 * The form body of one job: the job description with the partner credentials, plus any extra
 * form fields the job takes (an export `template`, an employee feed in `data`).
 */
export function expensifyFormBody(
  auth: ExpensifyAuthParams,
  job: Record<string, unknown>,
  fields: Record<string, string> = {}
): string {
  const form = new URLSearchParams()
  form.set(
    'requestJobDescription',
    JSON.stringify({
      ...job,
      credentials: {
        partnerUserID: auth.providerWorkspaceId,
        partnerUserSecret: auth.accessToken,
      },
    })
  )
  for (const [name, value] of Object.entries(fields)) form.set(name, value)
  return form.toString()
}

interface ExpensifyJobRequest {
  job: Record<string, unknown>
  fields?: Record<string, string>
}

/** The request of a tool whose job is built from its params by `build`. */
export function expensifyRequest<P extends ExpensifyAuthParams>(
  build: (params: P) => ExpensifyJobRequest,
  options: { retry?: boolean; binary?: boolean } = {}
): ToolConfig<P>['request'] {
  return {
    url: EXPENSIFY_API_URL,
    method: 'POST',
    headers: () => ({
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(options.binary ? {} : { Accept: 'application/json' }),
    }),
    body: (params) => {
      const { job, fields } = build(params)
      return expensifyFormBody(params, job, fields)
    },
    ...(options.binary ? { responseType: 'binary' as const } : {}),
    redirectPolicy: EXPENSIFY_REDIRECT_POLICY,
    ...(options.retry ? { retry: EXPENSIFY_READ_RETRY } : {}),
  }
}

/** Whether a parsed body is one of Expensify's `{ responseCode, responseMessage }` replies. */
export function isExpensifyReply(value: unknown): value is Record<string, unknown> {
  return isRecordLike(value) && typeof value.responseCode === 'number'
}

/** Throws the failure an Expensify reply describes. */
function throwExpensifyFailure(reply: Record<string, unknown>): never {
  throw new Error(describeExpensifyError(reply) ?? 'Expensify returned an unexpected response')
}

/**
 * The JSON body of a job, refusing anything that is not a reply with an accepted `responseCode`
 * (200, or 207 for the jobs that document a partial success).
 */
export async function readExpensifyReply(
  response: Response,
  accepted: readonly number[] = [200]
): Promise<Record<string, unknown>> {
  const text = await response.text()
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('Expensify returned an unexpected response')
  }
  if (!isExpensifyReply(data)) throw new Error('Expensify returned an unexpected response')
  if (!accepted.includes(data.responseCode as number)) throwExpensifyFailure(data)
  return data
}

/**
 * The name of a file an export job generated. The report exporter answers with the bare file
 * name as text (`onReceive.immediateResponse: ["returnRandomFileName"]`), and with a JSON reply
 * when the job fails.
 */
export async function readExpensifyFileName(response: Response): Promise<string> {
  const text = (await response.text()).trim()
  if (text.startsWith('{')) {
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      throw new Error('Expensify returned an unexpected response')
    }
    if (isExpensifyReply(data)) throwExpensifyFailure(data)
    throw new Error('Expensify returned an unexpected response')
  }
  if (!/^[^\s/\\]{1,255}$/.test(text)) throw new Error('Expensify returned an unexpected response')
  return text
}

/** A required text param, trimmed. */
export function expensifyText(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw new Error(`${label} is required`)
  return text
}

/** An optional text param, trimmed; blank means absent. */
export function optionalExpensifyText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.trim() || undefined
}

/** A `yyyy-mm-dd` date, the only date form the Integration Server takes. */
export function expensifyDate(value: unknown, label: string): string | undefined {
  const text = optionalExpensifyText(value)
  if (text === undefined) return undefined
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error(`${label} must be a yyyy-mm-dd date`)
  return text
}

/** A comma-separated list (or an array) of IDs, as the comma-joined string the API takes. */
export function expensifyIdList(value: unknown): string | undefined {
  const ids = splitList(value)
  return ids.length > 0 ? ids.join(',') : undefined
}

/** A JSON array param of objects, given as a value or as JSON text. */
export function expensifyObjectArray(
  value: unknown,
  label: string,
  { required }: { required: boolean }
): Record<string, unknown>[] | undefined {
  const parsed = parseJsonParam(value, label)
  if (parsed === undefined) {
    if (required) throw new Error(`${label} is required`)
    return undefined
  }
  if (!Array.isArray(parsed) || !parsed.every(isRecordLike)) {
    throw new Error(`${label} must be a JSON array of objects`)
  }
  if (required && parsed.length === 0) throw new Error(`${label} must not be empty`)
  return parsed
}

/** A FreeMarker template the user gave, or the default when blank. */
export function expensifyTemplate(value: unknown, fallback: string | undefined): string {
  const template = typeof value === 'string' && value.trim() ? value : fallback
  if (!template) throw new Error('Template is required for this file format')
  if (template.length > MAX_TEMPLATE_LENGTH) {
    throw new Error(`Template must be at most ${MAX_TEMPLATE_LENGTH} characters`)
  }
  return template
}

/** The `email` action of a job's `onFinish` list, when recipients are given. */
export function expensifyEmailAction(
  recipients: unknown,
  message?: unknown
): Record<string, string> | undefined {
  const list = splitList(recipients)
  if (list.length === 0) return undefined
  const text = optionalExpensifyText(message)
  return { actionName: 'email', recipients: list.join(','), ...(text ? { message: text } : {}) }
}

/** The records of an array field in a reply, keeping only objects. */
export function expensifyRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecordLike) : []
}
