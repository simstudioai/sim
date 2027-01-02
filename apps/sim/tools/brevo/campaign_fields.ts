import { toBooleanFromInput } from '@sim/utils/coerce'
import type { BrevoCampaignFieldParams } from '@/tools/brevo/types'
import { brevoBody, brevoIdList } from '@/tools/brevo/utils'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import { parseJsonObjectParam } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

/** Optional fields shared by Create Email Campaign and Update Email Campaign. */
export const CAMPAIGN_FIELD_PARAMS = {
  subject: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Subject, used when A/B testing is off',
  },
  senderEmail: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'From email address, a verified sender. Give senderEmail or senderId',
  },
  senderName: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'From name',
  },
  senderId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Sender ID to use instead of senderEmail',
  },
  htmlContent: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'HTML body, over 10 characters and under 1 MB. Give htmlContent or htmlUrl',
  },
  htmlUrl: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'URL of the HTML body',
  },
  listIds: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'IDs of the lists to send to, comma-separated. Required with scheduledAt',
  },
  segmentIds: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'IDs of the segments to send to, comma-separated, when listIds is not used',
  },
  exclusionListIds: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'IDs of lists to leave out, comma-separated',
  },
  exclusionSegmentIds: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'IDs of segments to leave out, comma-separated',
  },
  scheduledAt: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'When to send, with a timezone, such as 2026-02-01T09:00:00+01:00',
  },
  previewText: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Preview text shown after the subject in inboxes',
  },
  replyTo: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Reply-to email address',
  },
  toField: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Personalized To field, such as {FNAME} {LNAME}',
  },
  tag: { type: 'string', required: false, visibility: 'user-or-llm', description: 'Tag' },
  params: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Values for placeholders in a classic campaign using the new template language, such as {"FNAME": "Joe"}',
  },
  attachmentUrl: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Public URL of a file to attach',
  },
  header: { type: 'string', required: false, visibility: 'user-or-llm', description: 'Header' },
  footer: { type: 'string', required: false, visibility: 'user-or-llm', description: 'Footer' },
  utmCampaign: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'utm_campaign value (letters, digits and spaces); defaults to the campaign name',
  },
  inlineImageActivation: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Embed images in the email (under 4 MB; at most 5000 recipients)',
  },
  mirrorActive: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Include a link to view the email in a browser',
  },
  sendAtBestTime: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Send to each contact at their best time on the scheduled date',
  },
  abTesting: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Test two subjects (subjectA, subjectB) on a sample before sending the winner',
  },
  subjectA: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Subject A of the A/B test',
  },
  subjectB: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Subject B of the A/B test',
  },
  splitRule: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Percent of recipients in each A/B test group, 1 to 50',
  },
  winnerCriteria: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'How the A/B winner is picked: open or click. Required when splitRule is under 50',
  },
  winnerDelay: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Hours the A/B test runs before the winner is sent, 1 to 168',
  },
  unsubscriptionPageId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the unsubscription page to use instead of the default',
  },
  updateFormId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'ID of the update-profile form; required when the template has {{ update_profile }}',
  },
} as const satisfies ToolConfig['params']

/** Brevo takes the sender by ID or by email, not both. */
function sender(params: BrevoCampaignFieldParams): Record<string, unknown> | undefined {
  const id = parseIntegerParam(params.senderId, 'senderId', { min: 1 })
  const email = params.senderEmail?.trim()
  if (id === undefined && !email) {
    if (params.senderName?.trim()) throw new Error('Give a senderEmail or senderId with senderName')
    return undefined
  }
  return brevoBody({
    ...(id !== undefined ? { id } : { email }),
    name: params.senderName?.trim(),
  })
}

function recipients(params: BrevoCampaignFieldParams): Record<string, unknown> | undefined {
  const body = brevoBody({
    listIds: brevoIdList(params.listIds, 'listIds'),
    segmentIds: brevoIdList(params.segmentIds, 'segmentIds'),
    exclusionListIds: brevoIdList(params.exclusionListIds, 'exclusionListIds'),
    exclusionSegmentIds: brevoIdList(params.exclusionSegmentIds, 'exclusionSegmentIds'),
  })
  return Object.keys(body).length > 0 ? body : undefined
}

/**
 * The campaign fields under Brevo's names, leaving out the ones not given.
 * https://developers.brevo.com/reference/create-email-campaign
 */
export function campaignFieldsBody(params: BrevoCampaignFieldParams): Record<string, unknown> {
  const winnerCriteria = params.winnerCriteria?.trim()
  if (winnerCriteria && winnerCriteria !== 'open' && winnerCriteria !== 'click') {
    throw new Error('winnerCriteria must be open or click')
  }
  if (params.htmlContent?.trim() && params.htmlUrl?.trim()) {
    throw new Error('Give htmlContent or htmlUrl, not both')
  }
  return brevoBody({
    sender: sender(params),
    subject: params.subject?.trim(),
    htmlContent: params.htmlContent?.trim() ? params.htmlContent : undefined,
    htmlUrl: params.htmlUrl?.trim(),
    recipients: recipients(params),
    scheduledAt: params.scheduledAt?.trim(),
    previewText: params.previewText?.trim(),
    replyTo: params.replyTo?.trim(),
    toField: params.toField?.trim(),
    tag: params.tag?.trim(),
    params: parseJsonObjectParam(params.params, 'params'),
    attachmentUrl: params.attachmentUrl?.trim(),
    header: params.header?.trim(),
    footer: params.footer?.trim(),
    utmCampaign: params.utmCampaign?.trim(),
    inlineImageActivation: toBooleanFromInput(params.inlineImageActivation),
    mirrorActive: toBooleanFromInput(params.mirrorActive),
    sendAtBestTime: toBooleanFromInput(params.sendAtBestTime),
    abTesting: toBooleanFromInput(params.abTesting),
    subjectA: params.subjectA?.trim(),
    subjectB: params.subjectB?.trim(),
    splitRule: parseIntegerParam(params.splitRule, 'splitRule', { min: 1, max: 50 }),
    winnerCriteria: winnerCriteria || undefined,
    winnerDelay: parseIntegerParam(params.winnerDelay, 'winnerDelay', { min: 1, max: 168 }),
    unsubscriptionPageId: params.unsubscriptionPageId?.trim(),
    updateFormId: params.updateFormId?.trim(),
  })
}
