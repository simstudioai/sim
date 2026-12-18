import type { Logger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { getErrorMessage } from '@sim/utils/errors'
import { htmlToText } from 'html-to-text'
import { pollingIdempotency } from '@/lib/core/idempotency/service'
import { isUnavailableFailure } from '@/lib/core/orchestration/types'
import { isMicrosoftGraphUrl, microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { fetchWithRetry } from '@/lib/knowledge/documents/secure-fetch.server'
import { AttachmentDownloadBudget } from '@/lib/uploads/utils/attachment-download-budget'
import {
  getProviderConfig,
  type PollingProviderHandler,
  type PollOutcome,
  type PollWebhookContext,
} from '@/lib/webhooks/polling/types'
import {
  holdsCursorPastCompletedItems,
  isUncountedPollFailure,
  markWebhookFailed,
  markWebhookSuccess,
  POLL_ATTACHMENT_TIMEOUT_MS,
  PollFetchError,
  readPollRetryAfterMs,
  readWebhookProviderConfig,
  recordPollSourceFailure,
  resolveOAuthCredential,
  skipUncountedPollFailure,
  throwIfAdmissionRefused,
  updateWebhookProviderConfig,
} from '@/lib/webhooks/polling/utils'
import { processPolledWebhookEvent } from '@/lib/webhooks/processor'
import { downloadAttachments } from '@/tools/outlook/read'
import type { OutlookAttachment } from '@/tools/outlook/types'

/** Hard cap on new emails read per poll, including those outside the monitored folders. */
const OUTLOOK_HARD_MAX_EMAILS = 200

/** Number of items to request per Graph API page. Decoupled from the total cap so pagination actually runs. */
const OUTLOOK_PAGE_SIZE = 50

/** Ends a listing whose next links never do. One this long is continued by the next poll. */
const MAX_PAGES_PER_POLL = 100

/** How much mail before the last poll each poll reads again, for emails Graph lists late. */
const OVERLAP_MS = 60_000

/**
 * The oldest mail a poll reads, about as far back as a Gmail trigger resumes, so one turned back
 * on after a long pause does not run months of old mail.
 */
const MAX_LOOKBACK_MS = 7 * 24 * 60 * 60_000

/** Bounds the stored config. Once this many are saved, each poll reads one new email. */
const MAX_HANDLED_EMAILS = 1000

interface OutlookWebhookConfig {
  credentialId: string
  folderIds?: string[]
  folderFilterBehavior?: 'INCLUDE' | 'EXCLUDE'
  markAsRead?: boolean
  maxEmailsPerPoll?: number
  /** The next poll reads mail received since {@link OVERLAP_MS} before this. */
  lastCheckedTimestamp?: string
  /** The emails in that range already handled, as {@link emailKey} to received time. */
  handledEmails?: Record<string, number>
  includeAttachments?: boolean
  includeRawEmail?: boolean
}

interface OutlookEmail {
  id: string
  conversationId: string
  subject: string
  bodyPreview: string
  body: {
    contentType: string
    content: string
  }
  from: {
    emailAddress: {
      name: string
      address: string
    }
  }
  toRecipients: Array<{
    emailAddress: {
      name: string
      address: string
    }
  }>
  ccRecipients?: Array<{
    emailAddress: {
      name: string
      address: string
    }
  }>
  bccRecipients?: OutlookEmailRecipient[]
  replyTo?: OutlookEmailRecipient[]
  receivedDateTime: string
  sentDateTime: string
  hasAttachments: boolean
  isRead: boolean
  parentFolderId: string
  internetMessageId?: string
  importance?: string
  categories?: string[]
  flag?: { flagStatus?: string }
  webLink?: string
}

interface OutlookEmailRecipient {
  emailAddress?: {
    name?: string
    address?: string
  }
}

interface SimplifiedOutlookEmail {
  id: string
  conversationId: string
  subject: string
  from: string
  to: string
  cc: string
  date: string
  bodyText: string
  bodyHtml: string
  hasAttachments: boolean
  attachments: OutlookAttachment[]
  isRead: boolean
  folderId: string
  messageId: string
  threadId: string
  bcc: string
  replyTo: string
  internetMessageId: string | null
  importance: string | null
  categories: string[]
  flagStatus: string | null
  bodyPreview: string
  webLink: string | null
}

function joinAddresses(recipients: OutlookEmailRecipient[] | undefined): string {
  return (
    recipients
      ?.map((recipient) => recipient.emailAddress?.address)
      .filter((address): address is string => Boolean(address))
      .join(', ') ?? ''
  )
}

interface OutlookWebhookPayload {
  email: SimplifiedOutlookEmail
  timestamp: string
  rawEmail?: OutlookEmail
}

function convertHtmlToPlainText(html: string): string {
  if (!html) return ''
  return htmlToText(html, {
    wordwrap: false,
    selectors: [
      { selector: 'a', options: { hideLinkHrefIfSameAsText: true, noAnchorUrl: true } },
      { selector: 'img', format: 'skip' },
      { selector: 'script', format: 'skip' },
      { selector: 'style', format: 'skip' },
    ],
    preserveNewlines: true,
  })
}

export const outlookPollingHandler: PollingProviderHandler = {
  provider: 'outlook',
  label: 'Outlook',

  async pollWebhook(ctx: PollWebhookContext): Promise<PollOutcome> {
    const { webhookData, workflowData, requestId, logger } = ctx
    const webhookId = webhookData.id
    const pollStartedAt = Date.now()

    try {
      logger.info(`Processing Outlook webhook: ${webhookId}`)

      const accessToken = await resolveOAuthCredential(webhookData, 'outlook', requestId)
      const config = getProviderConfig<OutlookWebhookConfig>(webhookData.providerConfig)
      const handled = new Map(Object.entries(config.handledEmails ?? {}))
      const readFrom = resolveReadFrom(config.lastCheckedTimestamp, handled, pollStartedAt, logger)

      const { read, emails, stoppedAt } = await fetchNewOutlookEmails(
        accessToken,
        config,
        readFrom,
        handled,
        logger
      )

      const { processedCount, failed, inProgress, refused } = await processOutlookEmails(
        emails,
        webhookData,
        workflowData,
        config,
        accessToken,
        requestId,
        logger
      )
      const failedCount = failed.size

      const saved =
        (await readWebhookProviderConfig(webhookId, logger)) ?? webhookData.providerConfig
      await updateWebhookProviderConfig(
        webhookId,
        nextPollState({
          read,
          stoppedAt,
          failed,
          inProgress,
          refused,
          saved: getProviderConfig<OutlookWebhookConfig>(saved),
          pollStartedAt,
        }),
        logger
      )

      if (refused) {
        await markWebhookSuccess(webhookId, logger)
        logger.info('Execution admission refused the webhook; left its items for a later poll', {
          webhookId,
        })
        return 'skipped'
      }

      if (failedCount > 0 && processedCount === 0) {
        await markWebhookFailed(webhookId, logger)
        logger.warn(`All ${failedCount} emails failed to process for webhook ${webhookId}`)
        return 'failure'
      }

      await markWebhookSuccess(webhookId, logger)
      logger.info(
        `Successfully processed ${processedCount} emails for webhook ${webhookId}${failedCount > 0 ? ` (${failedCount} failed)` : ''}`
      )
      return 'success'
    } catch (error) {
      const skipped = skipUncountedPollFailure(error, logger, webhookId)
      if (skipped) return skipped
      await recordPollSourceFailure(
        webhookData,
        pollStartedAt,
        error,
        `Error processing Outlook webhook ${webhookId}:`,
        logger
      )
      return 'failure'
    }
  },
}

/** Graph reports received times in whole seconds, so every position is one too. */
function toWholeSecond(ms: number): number {
  return Math.floor(ms / 1000) * 1000
}

/**
 * Identifies an email in the saved config, shorter than its ID of about 150 characters. Moving an
 * email gives it a new ID but leaves its Message-ID, so one that ran is recognized in whichever
 * monitored folder the workflow puts it. Outside those folders the ID is used, since the email can
 * share its Message-ID with one still to run: the sent copy of an email to oneself, for example.
 */
function emailKey(email: OutlookEmail, isMonitored: boolean): string {
  const identity =
    isMonitored && email.internetMessageId
      ? `${email.internetMessageId}:${email.receivedDateTime}`
      : email.id
  return sha256Hex(identity).slice(0, 16)
}

/** The received time this poll reads from, inclusive. */
function resolveReadFrom(
  lastCheckedTimestamp: string | undefined,
  handled: ReadonlyMap<string, number>,
  pollStartedAt: number,
  logger: Logger
): number {
  const [handledSecond, ...otherSeconds] = new Set(handled.values())
  if (handled.size >= MAX_HANDLED_EMAILS && otherSeconds.length === 0) {
    // More than a mailbox receives in a second: emails with no Message-ID that the workflow keeps
    // moving, each looking new after every run.
    logger.warn('Moved past a second with too many emails', { handledCount: handled.size })
    return handledSecond + 1000
  }
  const savedPosition = (Date.parse(lastCheckedTimestamp ?? '') || pollStartedAt) - OVERLAP_MS
  const oldestPosition = pollStartedAt - MAX_LOOKBACK_MS
  if (savedPosition < oldestPosition) {
    logger.warn('Skipped mail older than the longest lookback', { lastCheckedTimestamp })
  }
  return toWholeSecond(Math.max(savedPosition, oldestPosition))
}

interface FetchedMail {
  /** Every new email read, oldest first, whatever folder it is in. */
  read: { email: OutlookEmail; key: string; receivedAt: number }[]
  /** The emails in `read` that are in the monitored folders. */
  emails: OutlookEmail[]
  /** The received time a limit stopped the poll at; unset once nothing newer was waiting. */
  stoppedAt?: number
}

/**
 * The saved state that makes the next poll continue where this one stopped: a minute before this
 * poll, or the last email it read when more are waiting and that is earlier, or an email another
 * poll has yet to finish. A failed email from the last minute is left unhandled, so the next poll
 * retries it; an older one is given up, so it cannot hold back the emails behind it.
 *
 * `saved` is the state stored now. A poll that overlapped this one may have moved it on, so its
 * handled emails are added to and its position is never moved back.
 */
function nextPollState({
  read,
  stoppedAt,
  failed,
  inProgress,
  refused,
  saved,
  pollStartedAt,
}: Pick<FetchedMail, 'read' | 'stoppedAt'> &
  Omit<ProcessedMail, 'processedCount'> & {
    saved: OutlookWebhookConfig
    pollStartedAt: number
  }): Pick<OutlookWebhookConfig, 'lastCheckedTimestamp' | 'handledEmails'> {
  const overlapStart = toWholeSecond(pollStartedAt - OVERLAP_MS)
  const reachedAt = refused ? Date.parse(refused.receivedDateTime) : stoppedAt
  let resumeFrom = Math.min(reachedAt ?? overlapStart, overlapStart)

  const nextHandled = new Map(Object.entries(saved.handledEmails ?? {}))
  for (const { email, key, receivedAt } of read) {
    if (email === refused) break
    if (inProgress.has(email)) {
      resumeFrom = Math.min(resumeFrom, receivedAt)
      continue
    }
    if (failed.has(email) && receivedAt >= overlapStart) continue
    nextHandled.set(key, receivedAt)
  }
  const savedPosition = toWholeSecond(
    (Date.parse(saved.lastCheckedTimestamp ?? '') || 0) - OVERLAP_MS
  )
  // Capped, so a position saved by a server whose clock runs ahead cannot skip mail yet to arrive.
  const latestPosition = toWholeSecond(Date.now() - OVERLAP_MS)
  resumeFrom = Math.max(resumeFrom, Math.min(savedPosition, latestPosition))
  const reread = [...nextHandled].filter(([, receivedAt]) => receivedAt >= resumeFrom)

  return {
    lastCheckedTimestamp: new Date(resumeFrom + OVERLAP_MS).toISOString(),
    handledEmails: reread.length > 0 ? Object.fromEntries(reread) : undefined,
  }
}

/** Reads mail received since `readFrom`, oldest first, passing over the emails in `handled`. */
async function fetchNewOutlookEmails(
  accessToken: string,
  config: OutlookWebhookConfig,
  readFrom: number,
  handled: ReadonlyMap<string, number>,
  logger: Logger
): Promise<FetchedMail> {
  try {
    const isInMonitoredFolder = await createFolderFilter(accessToken, config, logger)

    const params = new URLSearchParams()
    params.append(
      '$select',
      'id,conversationId,subject,bodyPreview,body,from,toRecipients,ccRecipients,bccRecipients,replyTo,receivedDateTime,sentDateTime,hasAttachments,isRead,parentFolderId,internetMessageId,importance,categories,flag,webLink'
    )
    params.append('$orderby', 'receivedDateTime asc')
    params.append('$top', OUTLOOK_PAGE_SIZE.toString())
    params.append('$filter', `receivedDateTime ge ${new Date(readFrom).toISOString()}`)
    const maxEmails = Math.min(config.maxEmailsPerPoll || 25, OUTLOOK_HARD_MAX_EMAILS)
    const maxRead = Math.min(MAX_HANDLED_EMAILS - handled.size, OUTLOOK_HARD_MAX_EMAILS)

    const read: FetchedMail['read'] = []
    const emails: OutlookEmail[] = []
    let stoppedAt = readFrom
    let nextUrl = `${microsoftGraphUrl('/v1.0/me/messages')}?${params.toString()}`
    logger.info(`Fetching emails from: ${nextUrl}`)

    for (let page = 0; page < MAX_PAGES_PER_POLL; page++) {
      const response = await fetchWithRetry(nextUrl, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      })

      if (!response.ok) {
        const errorData = await response
          .json()
          .catch(() => ({ error: { message: 'Unknown error' } }))
        logger.error('Microsoft Graph API error:', {
          status: response.status,
          statusText: response.statusText,
          error: errorData,
        })
        throw new PollFetchError(
          `Microsoft Graph API error: ${response.status} ${response.statusText} - ${JSON.stringify(errorData)}`,
          response.status,
          readPollRetryAfterMs(response.headers.get('retry-after'), '')
        )
      }

      const data = await response.json()
      const pageEmails: OutlookEmail[] = data.value || []
      for (const email of pageEmails) {
        const isMonitored = isInMonitoredFolder(email)
        const key = emailKey(email, isMonitored)
        stoppedAt = Date.parse(email.receivedDateTime)
        if (handled.has(key)) continue
        read.push({ email, key, receivedAt: stoppedAt })
        if (isMonitored) emails.push(email)
        if (emails.length >= maxEmails || read.length >= maxRead) {
          return { read, emails, stoppedAt }
        }
      }

      const nextLink = data['@odata.nextLink'] as string | undefined
      if (!nextLink) return { read, emails }
      // A server-supplied link carries the bearer token when followed, so one off the Graph origin is dropped.
      if (!isMicrosoftGraphUrl(nextLink)) break
      nextUrl = nextLink
    }

    return { read, emails, stoppedAt }
  } catch (error) {
    const errorMessage = getErrorMessage(error, 'Unknown error')
    logger.error('Error fetching new Outlook emails:', errorMessage)
    throw error
  }
}

const OUTLOOK_WELL_KNOWN_FOLDERS = new Set([
  'inbox',
  'drafts',
  'sentitems',
  'deleteditems',
  'junkemail',
  'archive',
  'outbox',
])

function isWellKnownFolderName(folderId: string): boolean {
  return OUTLOOK_WELL_KNOWN_FOLDERS.has(folderId.toLowerCase())
}

async function resolveWellKnownFolderId(
  accessToken: string,
  folderName: string,
  logger: Logger
): Promise<string | null> {
  try {
    const response = await fetchWithRetry(microsoftGraphUrl(`/v1.0/me/mailFolders/${folderName}`), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    })

    if (!response.ok) {
      logger.warn(`Failed to resolve well-known folder '${folderName}': ${response.status}`)
      return null
    }

    const folder = await response.json()
    return folder.id || null
  } catch (error) {
    logger.error(`Error resolving well-known folder '${folderName}':`, error)
    return null
  }
}

async function resolveWellKnownFolderIds(
  accessToken: string,
  folderIds: string[],
  logger: Logger
): Promise<Map<string, string>> {
  const resolvedIds = new Map<string, string>()
  const wellKnownFolders = folderIds.filter(isWellKnownFolderName)
  if (wellKnownFolders.length === 0) return resolvedIds

  const resolutions = await Promise.all(
    wellKnownFolders.map(async (folderName) => {
      const actualId = await resolveWellKnownFolderId(accessToken, folderName, logger)
      return { folderName, actualId }
    })
  )

  for (const { folderName, actualId } of resolutions) {
    if (actualId) {
      resolvedIds.set(folderName.toLowerCase(), actualId)
    }
  }

  logger.info(`Resolved ${resolvedIds.size}/${wellKnownFolders.length} well-known folders`)
  return resolvedIds
}

/** Whether an email is in a folder the trigger monitors. */
async function createFolderFilter(
  accessToken: string,
  config: OutlookWebhookConfig,
  logger: Logger
): Promise<(email: OutlookEmail) => boolean> {
  const { folderIds, folderFilterBehavior } = config
  if (!folderIds?.length) return () => true

  const wellKnownFolders = folderIds.filter(isWellKnownFolderName)
  const resolvedFolderIds = await resolveWellKnownFolderIds(accessToken, folderIds, logger)
  if (resolvedFolderIds.size < wellKnownFolders.length) {
    logger.warn(
      `Could not resolve all well-known folders (${resolvedFolderIds.size}/${wellKnownFolders.length}) — skipping folder filter to avoid incorrect results`
    )
    return () => true
  }

  const monitored = new Set(
    folderIds.map((folderId) =>
      (resolvedFolderIds.get(folderId.toLowerCase()) ?? folderId).toLowerCase()
    )
  )
  return (email) =>
    monitored.has(email.parentFolderId.toLowerCase()) === (folderFilterBehavior === 'INCLUDE')
}

interface ProcessedMail {
  processedCount: number
  failed: ReadonlySet<OutlookEmail>
  /** Emails another poll of this webhook is handing over, or was when its process died. */
  inProgress: ReadonlySet<OutlookEmail>
  /** The email a usage-limit refusal stopped the batch at, after earlier emails ran. */
  refused?: OutlookEmail
}

async function processOutlookEmails(
  emails: OutlookEmail[],
  webhookData: PollWebhookContext['webhookData'],
  workflowData: PollWebhookContext['workflowData'],
  config: OutlookWebhookConfig,
  accessToken: string,
  requestId: string,
  logger: Logger
): Promise<ProcessedMail> {
  let processedCount = 0
  const failed = new Set<OutlookEmail>()
  const inProgress = new Set<OutlookEmail>()

  for (const email of emails) {
    try {
      const { outcome } = await pollingIdempotency.executeOrSkipInProgress(
        'outlook',
        `${webhookData.id}:${email.id}`,
        async () => {
          let attachments: OutlookAttachment[] = []
          if (config.includeAttachments && email.hasAttachments) {
            try {
              attachments = await downloadAttachments(
                email.id,
                accessToken,
                new AttachmentDownloadBudget({
                  signal: AbortSignal.timeout(POLL_ATTACHMENT_TIMEOUT_MS),
                }),
                {
                  fetchImpl: (url, init) => fetchWithRetry(url, init),
                  keepPartialOnLimit: true,
                  preferMetadataSize: true,
                  onSkip: (attachmentName, declaredSize) =>
                    logger.warn('Skipping Outlook attachment over the per-email byte budget', {
                      emailId: email.id,
                      attachmentName,
                      declaredSize,
                    }),
                  onFailure: (stage, status) =>
                    logger.warn('Outlook attachment request failed', {
                      emailId: email.id,
                      stage,
                      status,
                    }),
                }
              )
            } catch (error) {
              if (isUnavailableFailure(error)) throw error
              logger.error(`Error downloading attachments for email ${email.id}:`, error)
            }
          }

          const simplifiedEmail: SimplifiedOutlookEmail = {
            id: email.id,
            conversationId: email.conversationId,
            subject: email.subject || '',
            from: email.from?.emailAddress?.address || '',
            to: email.toRecipients?.map((r) => r.emailAddress.address).join(', ') || '',
            cc: email.ccRecipients?.map((r) => r.emailAddress.address).join(', ') || '',
            date: email.receivedDateTime,
            bodyText: (() => {
              const content = email.body?.content || ''
              const type = (email.body?.contentType || '').toLowerCase()
              if (!content) return email.bodyPreview || ''
              if (type === 'text' || type === 'text/plain') return content
              return convertHtmlToPlainText(content)
            })(),
            bodyHtml: email.body?.content || '',
            hasAttachments: email.hasAttachments,
            attachments,
            isRead: email.isRead,
            folderId: email.parentFolderId,
            messageId: email.id,
            threadId: email.conversationId,
            bcc: joinAddresses(email.bccRecipients),
            replyTo: joinAddresses(email.replyTo),
            internetMessageId: email.internetMessageId ?? null,
            importance: email.importance ?? null,
            categories: email.categories ?? [],
            flagStatus: email.flag?.flagStatus ?? null,
            bodyPreview: email.bodyPreview ?? '',
            webLink: email.webLink ?? null,
          }

          const payload: OutlookWebhookPayload = {
            email: simplifiedEmail,
            timestamp: new Date().toISOString(),
          }

          if (config.includeRawEmail) {
            payload.rawEmail = email
          }

          logger.info(
            `Processing email: ${email.subject} from ${email.from?.emailAddress?.address}`
          )

          const result = await processPolledWebhookEvent(
            webhookData,
            workflowData,
            payload,
            requestId
          )

          if (!result.success) {
            throwIfAdmissionRefused(result)
            logger.error(
              `Failed to process webhook for email ${email.id}:`,
              result.statusCode,
              result.error
            )
            throw new Error(`Webhook processing failed (${result.statusCode}): ${result.error}`)
          }

          if (config.markAsRead) {
            await markOutlookEmailAsRead(accessToken, email.id, logger)
          }

          return { emailId: email.id, processed: true }
        }
      )

      if (outcome === 'in-progress') {
        inProgress.add(email)
        continue
      }
      logger.info(`Successfully processed email ${email.id} for webhook ${webhookData.id}`)
      processedCount++
    } catch (error) {
      if (holdsCursorPastCompletedItems(error)) throw error
      if (isUncountedPollFailure(error)) {
        if (processedCount === 0) throw error
        return { processedCount, failed, inProgress, refused: email }
      }
      logger.error(`Error processing email ${email.id}:`, error)
      failed.add(email)
    }
  }

  return { processedCount, failed, inProgress }
}

async function markOutlookEmailAsRead(accessToken: string, messageId: string, logger: Logger) {
  try {
    const response = await fetchWithRetry(
      microsoftGraphUrl(`/v1.0/me/messages/${encodeURIComponent(messageId)}`),
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ isRead: true }),
      }
    )

    if (!response.ok) {
      logger.error(
        `Failed to mark email ${messageId} as read:`,
        response.status,
        await response.text()
      )
    }
  } catch (error) {
    logger.error(`Error marking email ${messageId} as read:`, error)
  }
}
