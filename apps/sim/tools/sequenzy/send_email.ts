import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord, toRecordOrNull } from '@sim/utils/object'
import { dryRunId } from '@/tools/dry-run'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { SequenzySendEmailParams, SequenzySendEmailResponse } from '@/tools/sequenzy/types'
import {
  extractSequenzyError,
  normalizeSequenzyRecipients,
  parseSequenzyJsonObject,
  SEQUENZY_API_BASE,
  sequenzyAuthParams,
  sequenzyHeaders,
  sequenzyOAuth,
  toStringArray,
} from '@/tools/sequenzy/utils'
import type { ToolConfig } from '@/tools/types'

/** Builds and validates the JSON body for `POST /api/v1/transactional/send`. */
function buildSequenzySendEmailBody(params: SequenzySendEmailParams): Record<string, unknown> {
  const to = normalizeSequenzyRecipients(params.to, 'to')
  if (!to) {
    throw new Error('At least one recipient email address is required')
  }

  const slug = params.slug?.trim()
  const subject = params.subject?.trim()
  const body = params.body?.trim()
  const trackAs = params.trackAs?.trim()

  if (!slug && (!subject || !body)) {
    throw new Error('Provide either a template slug OR both subject and body')
  }
  if (slug && trackAs) {
    throw new Error('trackAs can only be used with direct subject and body sends, not with slug')
  }

  const payload: Record<string, unknown> = { to }

  if (slug) {
    payload.slug = slug
  }
  if (subject) {
    payload.subject = subject
  }
  if (body) {
    payload.body = body
  }

  const preview = params.preview?.trim()
  if (preview) payload.preview = preview

  const from = params.from?.trim()
  if (from) payload.from = from

  const replyTo = params.replyTo?.trim()
  if (replyTo) payload.replyTo = replyTo

  const cc = normalizeSequenzyRecipients(params.cc, 'cc')
  if (cc) payload.cc = cc

  const bcc = normalizeSequenzyRecipients(params.bcc, 'bcc')
  if (bcc) payload.bcc = bcc

  const variables = parseSequenzyJsonObject(params.variables, 'variables')
  if (variables) payload.variables = variables

  if (params.emailType) {
    payload.emailType = params.emailType
  }

  if (trackAs) {
    payload.trackAs = trackAs
  }

  const subscriberExternalId = params.subscriberExternalId?.trim()
  if (subscriberExternalId) {
    payload.subscriberExternalId = subscriberExternalId
  }

  return payload
}

export const sequenzySendEmailTool: ToolConfig<SequenzySendEmailParams, SequenzySendEmailResponse> =
  {
    id: 'sequenzy_send_email',
    name: 'Sequenzy Send Email',
    description:
      'Send a transactional or marketing email via Sequenzy using a saved template slug or direct subject and HTML body.',
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,
    oauth: sequenzyOAuth,

    params: {
      ...sequenzyAuthParams,
      to: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Recipient email address, or comma-separated list of up to 50 recipient email addresses',
      },
      slug: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Saved transactional template slug in Sequenzy (provide either slug or both subject and body)',
      },
      subject: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Email subject line for direct-content sends',
      },
      body: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Email HTML or plain text body for direct-content sends',
      },
      preview: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Inbox preview text shown next to the subject line',
      },
      from: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Custom sender address on a verified Sequenzy domain',
      },
      replyTo: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Reply-to email address',
      },
      cc: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Comma-separated carbon copy (CC) email addresses',
      },
      bcc: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Comma-separated blind carbon copy (BCC) email addresses',
      },
      variables: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description: 'JSON object of merge variables for template or body rendering',
      },
      emailType: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Email type: "transactional" (default) or "marketing"',
      },
      trackAs: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Slug to group direct-content sends under a code-managed transactional email for stats (cannot be combined with slug)',
      },
      subscriberExternalId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'External user ID for analytics and localization on single-recipient sends',
      },
      idempotencyKey: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Optional Idempotency-Key header to prevent duplicate sends when retrying the same request',
      },
    },

    request: {
      url: `${SEQUENZY_API_BASE}/transactional/send`,
      method: 'POST',
      headers: (params) => {
        const headers = sequenzyHeaders(params.accessToken, true)
        const idempotencyKey = params.idempotencyKey?.trim()
        if (idempotencyKey) {
          headers['Idempotency-Key'] = idempotencyKey
        }
        return headers
      },
      body: (params) => buildSequenzySendEmailBody(params),
    },

    dryRunOutput: (params) => {
      const to = normalizeSequenzyRecipients(params.to, 'to')
      return {
        success: true,
        emailSendId: dryRunId('email_send'),
        emailType: params.emailType ?? 'transactional',
        jobId: null,
        to: toStringArray(to),
        captured: false,
        idempotentReplay: false,
        transactional: null,
      }
    },

    transformResponse: async (response: Response): Promise<SequenzySendEmailResponse> => {
      const data = toRecord(await response.json())
      const emailSendId =
        typeof data.emailSendId === 'string' && data.emailSendId.trim().length > 0
          ? data.emailSendId.trim()
          : ''

      if (data.success !== true || !emailSendId) {
        return {
          success: false,
          output: {
            success: false,
            emailSendId: '',
            emailType: typeof data.emailType === 'string' ? data.emailType : 'transactional',
            jobId: null,
            to: [],
            captured: false,
            idempotentReplay: false,
            transactional: null,
          },
          error: extractSequenzyError(
            data,
            'Sequenzy did not return a valid emailSendId for this send'
          ),
        }
      }

      const rawTransactional = toRecordOrNull(data.transactional)
      const transactional =
        rawTransactional && typeof rawTransactional.id === 'string'
          ? {
              id: rawTransactional.id,
              slug: typeof rawTransactional.slug === 'string' ? rawTransactional.slug : '',
              name: typeof rawTransactional.name === 'string' ? rawTransactional.name : '',
            }
          : null

      return {
        success: true,
        output: {
          success: true,
          emailSendId,
          emailType: typeof data.emailType === 'string' ? data.emailType : 'transactional',
          jobId: toStringOrNull(data.jobId),
          to: toStringArray(data.to),
          captured: Boolean(data.captured),
          idempotentReplay: Boolean(data.idempotentReplay),
          transactional,
        },
      }
    },

    outputs: {
      success: { type: 'boolean', description: 'Whether the email was accepted for sending' },
      emailSendId: { type: 'string', description: 'Durable Sequenzy email send ID' },
      emailType: {
        type: 'string',
        description: 'Accepted email type ("transactional" or "marketing")',
      },
      jobId: {
        type: 'string',
        description: 'Queue job ID (deprecated; prefer emailSendId)',
        nullable: true,
      },
      to: {
        type: 'array',
        description: 'Recipient email addresses accepted for delivery',
        items: { type: 'string', description: 'Recipient email address' },
      },
      captured: {
        type: 'boolean',
        description: 'Whether the send was captured without live delivery (e.g., sink address)',
      },
      idempotentReplay: {
        type: 'boolean',
        description: 'Whether this response replayed a previous send with the same Idempotency-Key',
      },
      transactional: {
        type: 'json',
        description: 'Template metadata when sent via slug or trackAs',
        nullable: true,
        properties: {
          id: { type: 'string', description: 'Transactional email template ID' },
          slug: { type: 'string', description: 'Transactional email template slug' },
          name: { type: 'string', description: 'Transactional email template name' },
        },
      },
    },
  }
