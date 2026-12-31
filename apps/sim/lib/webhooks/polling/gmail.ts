import type { Logger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { pollingIdempotency } from '@/lib/core/idempotency/service'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { isUnavailableFailure } from '@/lib/core/orchestration/types'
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
  recordPollSourceFailure,
  resolveOAuthCredential,
  skipUncountedPollFailure,
  throwIfAdmissionRefused,
  updateWebhookProviderConfig,
} from '@/lib/webhooks/polling/utils'
import { processPolledWebhookEvent } from '@/lib/webhooks/processor'
import type { GmailAttachment } from '@/tools/gmail/types'
import { downloadAttachments, extractAttachmentInfo } from '@/tools/gmail/utils'

/** Gmail's largest `maxResults` for a message search. */
const GMAIL_MAX_SEARCH_RESULTS = 500

/** Overlap a time-bounded search keeps before the last poll, so mail indexed late isn't missed. */
const SEARCH_CUTOFF_BUFFER_MS = 180_000

interface GmailWebhookConfig {
  labelIds: string[]
  labelFilterBehavior: 'INCLUDE' | 'EXCLUDE'
  markAsRead: boolean
  searchQuery?: string
  maxEmailsPerPoll?: number
  lastCheckedTimestamp?: string
  historyId?: string
  /**
   * Emails a poll delivered before a usage-limit refusal stopped it, saved with the cursor it held
   * at. Later polls from that cursor, or a search resync once Gmail expires it, skip them; any later
   * cursor save clears it.
   */
  partialRecord?: { historyId: string; deliveredIds: string[] }
  includeAttachments?: boolean
  includeRawEmail?: boolean
}

interface GmailEmail {
  id: string
  threadId: string
  historyId?: string
  labelIds?: string[]
  payload?: Record<string, unknown>
  snippet?: string
  internalDate?: string
}

interface FetchedMail {
  emails: GmailEmail[]
  latestHistoryId?: string
  /** For mail read from history, the cursor that makes a later poll start at each message. */
  resumeFrom?: Map<string, string>
}

interface SimplifiedEmail {
  id: string
  threadId: string
  subject: string
  from: string
  to: string
  cc: string
  bcc: string | null
  replyTo: string | null
  rfcMessageId: string | null
  inReplyTo: string | null
  references: string | null
  snippet: string | null
  date: string | null
  bodyText: string
  bodyHtml: string
  labels: string[]
  hasAttachments: boolean
  attachments: GmailAttachment[]
}

interface GmailWebhookPayload {
  email: SimplifiedEmail
  timestamp: string
  rawEmail?: GmailEmail
}

export const gmailPollingHandler: PollingProviderHandler = {
  provider: 'gmail',
  label: 'Gmail',

  async pollWebhook(ctx: PollWebhookContext): Promise<PollOutcome> {
    const { webhookData, workflowData, requestId, logger } = ctx
    const webhookId = webhookData.id
    const pollStartedAt = Date.now()

    try {
      const accessToken = await resolveOAuthCredential(webhookData, 'google-email', requestId)

      const config = getProviderConfig<GmailWebhookConfig>(webhookData.providerConfig)
      const now = new Date()

      const { emails, latestHistoryId, resumeFrom } = await fetchNewEmails(
        accessToken,
        config,
        logger
      )
      const pollState = {
        lastCheckedTimestamp: now.toISOString(),
        // Omit unless this poll held a cursor, so it can't clear one an overlapping poll stored.
        ...(config.historyId || latestHistoryId ? { historyId: latestHistoryId } : {}),
        ...(config.partialRecord ? { partialRecord: undefined } : {}),
      }

      if (!emails.length) {
        await updateWebhookProviderConfig(webhookId, pollState, logger)
        await markWebhookSuccess(webhookId, logger)
        logger.info(`No new emails found for webhook ${webhookId}`)
        return 'success'
      }

      logger.info(`Found ${emails.length} new emails for webhook ${webhookId}`)

      const { processedCount, failedCount, refused } = await processEmails(
        emails,
        resumeFrom,
        webhookData,
        workflowData,
        config,
        accessToken,
        requestId,
        logger
      )

      if (refused) {
        // Keeps `lastCheckedTimestamp`, so a search resync after the history expires still reaches
        // the refused email. Carries every earlier delivery, which that resync would also find.
        await updateWebhookProviderConfig(
          webhookId,
          {
            historyId: refused.historyId,
            partialRecord: {
              historyId: refused.historyId,
              deliveredIds: [
                ...(config.partialRecord?.deliveredIds ?? []),
                ...refused.deliveredIds,
              ],
            },
          },
          logger
        )
        await markWebhookSuccess(webhookId, logger)
        logger.info('Execution admission refused the webhook; left its items for a later poll', {
          webhookId,
        })
        return 'skipped'
      }

      await updateWebhookProviderConfig(webhookId, pollState, logger)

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
        `Error processing Gmail webhook ${webhookId}:`,
        logger
      )
      return 'failure'
    }
  },
}

/**
 * Reads new mail from Gmail's history, oldest first, or through search when there is no cursor. A
 * poll that reaches its email cap stops its cursor at that history record, so the rest of a
 * backlog is left for later polls.
 */
async function fetchNewEmails(
  accessToken: string,
  config: GmailWebhookConfig,
  logger: Logger
): Promise<FetchedMail> {
  try {
    if (config.historyId) {
      const maxEmails = config.maxEmailsPerPoll || 25
      let latestHistoryId = config.historyId
      const resumeFrom = new Map<string, string>()
      const delivered =
        config.partialRecord?.historyId === config.historyId
          ? new Set(config.partialRecord.deliveredIds)
          : undefined
      let cursor = config.historyId
      let pageToken: string | undefined

      do {
        let historyUrl = `https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=${encodeURIComponent(config.historyId)}&historyTypes=messageAdded`
        if (pageToken) {
          historyUrl += `&pageToken=${encodeURIComponent(pageToken)}`
        }

        const historyResponse = await outboundFetch(historyUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })

        if (!historyResponse.ok) {
          const status = historyResponse.status

          if (status === 404 || status === 400) {
            await historyResponse.body?.cancel().catch(() => {})
            logger.info(
              `Gmail rejected history cursor ${config.historyId} (${status}); resyncing through search`
            )
            return resyncAfterExpiredHistory(accessToken, config, logger)
          }

          const errorData = await historyResponse.json().catch(() => ({}))
          logger.warn('Gmail history API error:', {
            status,
            statusText: historyResponse.statusText,
            error: errorData,
          })

          throw new PollFetchError(
            `Gmail API error ${status}: ${JSON.stringify(errorData)}`,
            status,
            readPollRetryAfterMs(historyResponse.headers.get('retry-after'), '')
          )
        }

        const historyData = await historyResponse.json()

        if (historyData.historyId) {
          latestHistoryId = historyData.historyId
        }

        pageToken = historyData.nextPageToken

        for (const record of historyData.history ?? []) {
          for (const { message } of record.messagesAdded ?? []) {
            if (!resumeFrom.has(message.id) && !delivered?.has(message.id)) {
              resumeFrom.set(message.id, cursor)
            }
          }
          cursor = record.id
          if (resumeFrom.size >= maxEmails) {
            latestHistoryId = cursor
            pageToken = undefined
            break
          }
        }
      } while (pageToken)

      if (!resumeFrom.size) {
        return { emails: [], latestHistoryId }
      }

      logger.info(`Processing ${resumeFrom.size} emails from history API`)

      const emailResults = await Promise.allSettled(
        [...resumeFrom.keys()].map((messageId) => getEmailDetails(accessToken, messageId))
      )
      const emails = filterEmailsByLabels(fetchedEmails(emailResults, logger), config)

      return { emails, latestHistoryId, resumeFrom }
    }

    return searchEmails(accessToken, config, logger)
  } catch (error) {
    const errorMessage = getErrorMessage(error, 'Unknown error')
    logger.error('Error fetching new emails:', errorMessage)
    throw error
  }
}

function buildGmailSearchQuery(config: {
  labelIds?: string[]
  labelFilterBehavior?: 'INCLUDE' | 'EXCLUDE'
  searchQuery?: string
}): string {
  let labelQuery = ''
  if (config.labelIds && config.labelIds.length > 0) {
    const labelParts = config.labelIds.map((label) => `label:${label}`).join(' OR ')
    labelQuery =
      config.labelFilterBehavior === 'INCLUDE'
        ? config.labelIds.length > 1
          ? `(${labelParts})`
          : labelParts
        : config.labelIds.length > 1
          ? `-(${labelParts})`
          : `-${labelParts}`
  }

  let searchQueryPart = ''
  if (config.searchQuery?.trim()) {
    searchQueryPart = config.searchQuery.trim()
    if (searchQueryPart.includes(' OR ') || searchQueryPart.includes(' AND ')) {
      searchQueryPart = `(${searchQueryPart})`
    }
  }

  let baseQuery = ''
  if (labelQuery && searchQueryPart) {
    baseQuery = `${labelQuery} ${searchQueryPart}`
  } else if (searchQueryPart) {
    baseQuery = searchQueryPart
  } else if (labelQuery) {
    baseQuery = labelQuery
  } else {
    baseQuery = 'in:inbox'
  }

  return baseQuery
}

async function searchEmails(
  accessToken: string,
  config: GmailWebhookConfig,
  logger: Logger,
  resync?: { skipIds: ReadonlySet<string> }
) {
  try {
    const baseQuery = buildGmailSearchQuery(config)
    let timeConstraint = ''

    if (resync && config.lastCheckedTimestamp) {
      // A resync reads exactly what arrived since the last poll, however long ago, so it neither
      // skips mail outside a rounded window nor reruns mail that was delivered before it.
      const cutoff = Date.parse(config.lastCheckedTimestamp) - SEARCH_CUTOFF_BUFFER_MS
      timeConstraint = ` after:${Math.floor(cutoff / 1000)}`
    } else if (config.lastCheckedTimestamp) {
      const lastCheckedTime = new Date(config.lastCheckedTimestamp)
      const now = new Date()
      const minutesSinceLastCheck = (now.getTime() - lastCheckedTime.getTime()) / (60 * 1000)

      if (minutesSinceLastCheck < 60) {
        const cutoffTime = new Date(lastCheckedTime.getTime() - SEARCH_CUTOFF_BUFFER_MS)
        const timestamp = Math.floor(cutoffTime.getTime() / 1000)
        timeConstraint = ` after:${timestamp}`
      } else if (minutesSinceLastCheck < 24 * 60) {
        const hours = Math.ceil(minutesSinceLastCheck / 60) + 1
        timeConstraint = ` newer_than:${hours}h`
      } else {
        const days = Math.min(Math.ceil(minutesSinceLastCheck / (24 * 60)), 7) + 1
        timeConstraint = ` newer_than:${days}d`
      }
    } else {
      timeConstraint = ' newer_than:1d'
    }

    const query = `${baseQuery}${timeConstraint}`
    // A resync also lists the emails it will skip, so they can't take the place of new ones, up to
    // the most one page of results can hold.
    const maxResults = Math.min(
      (config.maxEmailsPerPoll || 25) + (resync?.skipIds.size ?? 0),
      GMAIL_MAX_SEARCH_RESULTS
    )
    const searchUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(query)}&maxResults=${maxResults}`

    const searchResponse = await outboundFetch(searchUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })

    if (!searchResponse.ok) {
      const errorData = await searchResponse.json()
      logger.error('Gmail search API error:', {
        status: searchResponse.status,
        statusText: searchResponse.statusText,
        query,
        error: errorData,
      })
      throw new PollFetchError(
        `Gmail API error: ${searchResponse.status} ${searchResponse.statusText} - ${JSON.stringify(errorData)}`,
        searchResponse.status,
        readPollRetryAfterMs(searchResponse.headers.get('retry-after'), '')
      )
    }

    const searchData = await searchResponse.json()

    if (!searchData.messages || !searchData.messages.length) {
      logger.info(`No emails found matching query: ${query}`)
      return { emails: [], latestHistoryId: config.historyId }
    }

    const idsToFetch = searchData.messages
      .filter((message: { id: string }) => !resync?.skipIds.has(message.id))
      .slice(0, config.maxEmailsPerPoll || 25)
    let latestHistoryId = config.historyId

    logger.info(
      `Processing ${idsToFetch.length} emails from search API (total matches: ${searchData.messages.length})`
    )

    const emailResults = await Promise.allSettled(
      idsToFetch.map((message: { id: string }) => getEmailDetails(accessToken, message.id))
    )
    const emails = fetchedEmails(emailResults, logger)

    if (emails.length > 0 && emails[0].historyId) {
      latestHistoryId = emails[0].historyId
    }

    return { emails, latestHistoryId }
  } catch (error) {
    const errorMessage = getErrorMessage(error, 'Unknown error')
    logger.error('Error searching emails:', errorMessage)
    throw error
  }
}

/**
 * Full-syncs through search after Gmail rejects the history cursor (404 once it ages out of
 * retained history). Adopts a new cursor but never the rejected one, which a quiet mailbox's
 * profile still reports, so the webhook polls through search until matching mail supplies one.
 */
async function resyncAfterExpiredHistory(
  accessToken: string,
  config: GmailWebhookConfig,
  logger: Logger
) {
  const searchResult = await searchEmails(accessToken, config, logger, {
    skipIds: new Set(config.partialRecord?.deliveredIds),
  })
  const candidate =
    searchResult.latestHistoryId !== config.historyId
      ? searchResult.latestHistoryId
      : await getGmailProfileHistoryId(accessToken, logger)
  const latestHistoryId = candidate && candidate !== config.historyId ? candidate : undefined
  if (!latestHistoryId) {
    logger.info('No replacement Gmail history cursor yet; polling through search')
  }
  return { emails: searchResult.emails, latestHistoryId }
}

async function getGmailProfileHistoryId(
  accessToken: string,
  logger: Logger
): Promise<string | null> {
  try {
    const response = await outboundFetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    if (!response.ok) {
      logger.warn(`Failed to fetch Gmail profile for fresh historyId: ${response.status}`)
      return null
    }
    const profile = await response.json()
    return (profile.historyId as string | undefined) ?? null
  } catch (error) {
    logger.warn('Error fetching Gmail profile:', error)
    return null
  }
}

/**
 * The emails a detail batch fetched. An egress outage on any of them is rethrown rather than
 * dropped, so the poll is skipped with its cursor unchanged instead of advancing past the mail.
 */
function fetchedEmails(results: PromiseSettledResult<GmailEmail>[], logger: Logger): GmailEmail[] {
  const emails: GmailEmail[] = []
  let failed = 0
  for (const result of results) {
    if (result.status === 'fulfilled') {
      emails.push(result.value)
      continue
    }
    if (isUnavailableFailure(result.reason)) throw result.reason
    failed++
  }
  if (failed > 0) logger.warn(`Failed to fetch ${failed} email details`)
  return emails
}

async function getEmailDetails(accessToken: string, messageId: string): Promise<GmailEmail> {
  const messageUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}?format=full`

  const messageResponse = await fetchWithRetry(
    messageUrl,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    { maxRetries: 2, retryBudgetMs: 30_000 }
  )

  if (!messageResponse.ok) {
    const errorData = await messageResponse.json().catch(() => ({}))
    throw new Error(
      `Failed to fetch email details for message ${messageId}: ${messageResponse.status} ${messageResponse.statusText} - ${JSON.stringify(errorData)}`
    )
  }

  return await messageResponse.json()
}

function filterEmailsByLabels(emails: GmailEmail[], config: GmailWebhookConfig): GmailEmail[] {
  if (!config.labelIds.length) {
    return emails
  }

  return emails.filter((email) => {
    const emailLabels = email.labelIds || []
    const hasMatchingLabel = config.labelIds.some((configLabel) =>
      emailLabels.includes(configLabel)
    )
    return config.labelFilterBehavior === 'INCLUDE' ? hasMatchingLabel : !hasMatchingLabel
  })
}

async function processEmails(
  emails: GmailEmail[],
  resumeFrom: FetchedMail['resumeFrom'],
  webhookData: PollWebhookContext['webhookData'],
  workflowData: PollWebhookContext['workflowData'],
  config: GmailWebhookConfig,
  accessToken: string,
  requestId: string,
  logger: Logger
): Promise<{
  processedCount: number
  failedCount: number
  /** Where a usage-limit refusal stopped the batch, and what this poll delivered before it. */
  refused?: { historyId: string; deliveredIds: string[] }
}> {
  let processedCount = 0
  let failedCount = 0
  const deliveredIds: string[] = []

  for (const email of emails) {
    try {
      await pollingIdempotency.executeWithIdempotency(
        'gmail',
        `${webhookData.id}:${email.id}`,
        async () => {
          const headers: Record<string, string> = {}
          const payload = email.payload as Record<string, unknown> | undefined
          if (payload?.headers && Array.isArray(payload.headers)) {
            for (const header of payload.headers as { name: string; value: string }[]) {
              headers[header.name.toLowerCase()] = header.value
            }
          }

          let textContent = ''
          let htmlContent = ''

          const extractContent = (part: Record<string, unknown>) => {
            if (!part) return

            if (part.mimeType === 'text/plain') {
              const body = part.body as { data?: string } | undefined
              if (body?.data) {
                textContent = Buffer.from(body.data, 'base64').toString('utf-8')
              }
            } else if (part.mimeType === 'text/html') {
              const body = part.body as { data?: string } | undefined
              if (body?.data) {
                htmlContent = Buffer.from(body.data, 'base64').toString('utf-8')
              }
            }

            if (part.parts && Array.isArray(part.parts)) {
              for (const subPart of part.parts) {
                extractContent(subPart as Record<string, unknown>)
              }
            }
          }

          if (payload) {
            extractContent(payload)
          }

          let date: string | null = null
          if (headers.date) {
            try {
              date = new Date(headers.date).toISOString()
            } catch (_e) {}
          } else if (email.internalDate) {
            date = new Date(Number.parseInt(email.internalDate)).toISOString()
          }

          let attachments: GmailAttachment[] = []
          const hasAttachments = payload ? extractAttachmentInfo(payload).length > 0 : false

          if (config.includeAttachments && hasAttachments && payload) {
            try {
              const attachmentInfo = extractAttachmentInfo(payload)
              attachments = await downloadAttachments(
                email.id,
                attachmentInfo,
                accessToken,
                new AttachmentDownloadBudget({
                  signal: AbortSignal.timeout(POLL_ATTACHMENT_TIMEOUT_MS),
                })
              )
            } catch (error) {
              if (isUnavailableFailure(error)) throw error
              logger.error(`Error downloading attachments for email ${email.id}:`, error)
            }
          }

          const simplifiedEmail: SimplifiedEmail = {
            id: email.id,
            threadId: email.threadId,
            subject: headers.subject || '[No Subject]',
            from: headers.from || '',
            to: headers.to || '',
            cc: headers.cc || '',
            bcc: headers.bcc ?? null,
            replyTo: headers['reply-to'] ?? null,
            rfcMessageId: headers['message-id'] ?? null,
            inReplyTo: headers['in-reply-to'] ?? null,
            references: headers.references ?? null,
            snippet: email.snippet ?? null,
            date,
            bodyText: textContent,
            bodyHtml: htmlContent,
            labels: email.labelIds || [],
            hasAttachments,
            attachments,
          }

          const webhookPayload: GmailWebhookPayload = {
            email: simplifiedEmail,
            timestamp: new Date().toISOString(),
            ...(config.includeRawEmail ? { rawEmail: email } : {}),
          }

          const result = await processPolledWebhookEvent(
            webhookData,
            workflowData,
            webhookPayload,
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
            await markEmailAsRead(accessToken, email.id, logger)
          }

          return { emailId: email.id, processed: true }
        }
      )

      logger.info(`Successfully processed email ${email.id} for webhook ${webhookData.id}`)
      processedCount++
      deliveredIds.push(email.id)
    } catch (error) {
      if (holdsCursorPastCompletedItems(error)) throw error
      if (isUncountedPollFailure(error)) {
        if (processedCount === 0) throw error
        const historyId = resumeFrom?.get(email.id)
        if (historyId !== undefined) {
          return { processedCount, failedCount, refused: { historyId, deliveredIds } }
        }
      }
      const errorMessage = getErrorMessage(error, 'Unknown error')
      logger.error(`Error processing email ${email.id}:`, errorMessage)
      failedCount++
    }
  }

  return { processedCount, failedCount }
}

/**
 * Best effort, like Outlook's: the email's workflow has already been queued, so a failure here is
 * logged rather than thrown. Throwing would drop the email's duplicate check and run it again.
 */
async function markEmailAsRead(accessToken: string, messageId: string, logger: Logger) {
  const modifyUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/modify`

  try {
    const response = await outboundFetch(modifyUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ removeLabelIds: ['UNREAD'] }),
    })

    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new Error(
        `Failed to mark email ${messageId} as read: ${response.status} ${response.statusText}`
      )
    }
  } catch (error) {
    logger.error(`Error marking email ${messageId} as read:`, error)
  }
}
