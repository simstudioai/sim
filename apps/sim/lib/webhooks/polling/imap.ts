import { db } from '@sim/db'
import { workflowDeploymentVersion } from '@sim/db/schema'
import type { Logger } from '@sim/logger'
import { and, eq } from 'drizzle-orm'
import type { FetchMessageObject, ImapFlow, MailboxLockObject } from 'imapflow'
import { pollingIdempotency } from '@/lib/core/idempotency/service'
import {
  createSecureImapClient,
  hasImapEnvironmentReferences,
  normalizeLiteralImapConnection,
  resolveImapConnectionForActor,
} from '@/lib/imap/connection.server'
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
  skipUncountedPollFailure,
  throwIfAdmissionRefused,
  updateWebhookProviderConfig,
} from '@/lib/webhooks/polling/utils'
import { processPolledWebhookEvent } from '@/lib/webhooks/processor'

/** How far back the first poll of a mailbox (with no stored check time) searches. */
const FIRST_POLL_LOOKBACK_MS = 24 * 60 * 60 * 1000
/** How far before the stored check time each later search starts. */
const SINCE_BUFFER_MS = 60_000

interface ImapWebhookConfig {
  host: string
  port: number
  secure: boolean
  username: string
  password: string
  mailbox: string | string[]
  searchCriteria: string | Record<string, unknown>
  markAsRead: boolean
  includeAttachments: boolean
  lastProcessedUid?: number
  lastProcessedUidByMailbox?: Record<string, number>
  uidValidityByMailbox?: Record<string, string>
  lastCheckedTimestamp?: string
  maxEmailsPerPoll?: number
}

interface ImapAttachment {
  name: string
  data: Buffer
  mimeType: string
  size: number
}

interface SimplifiedImapEmail {
  uid: string
  messageId: string
  subject: string
  from: string
  to: string
  cc: string
  date: string | null
  bodyText: string
  bodyHtml: string
  mailbox: string
  hasAttachments: boolean
  attachments: ImapAttachment[]
}

interface ImapWebhookPayload {
  messageId: string
  subject: string
  from: string
  to: string
  cc: string
  date: string | null
  bodyText: string
  bodyHtml: string
  mailbox: string
  hasAttachments: boolean
  attachments: ImapAttachment[]
  email: SimplifiedImapEmail
  timestamp: string
}

async function resolvePollingConnection(
  webhookData: PollWebhookContext['webhookData'],
  workflowData: PollWebhookContext['workflowData'],
  config: ImapWebhookConfig
) {
  if (!hasImapEnvironmentReferences(config)) {
    return normalizeLiteralImapConnection(config)
  }

  if (!webhookData.deploymentVersionId) {
    throw new Error('Referenced IMAP authentication requires redeployment')
  }
  const [deployment] = await db
    .select({ createdBy: workflowDeploymentVersion.createdBy })
    .from(workflowDeploymentVersion)
    .where(
      and(
        eq(workflowDeploymentVersion.id, webhookData.deploymentVersionId),
        eq(workflowDeploymentVersion.workflowId, workflowData.id)
      )
    )
    .limit(1)
  if (!deployment?.createdBy) {
    throw new Error('Referenced IMAP authentication requires redeployment')
  }
  return resolveImapConnectionForActor({
    connection: config,
    actorUserId: deployment.createdBy,
    workspaceId: workflowData.workspaceId,
  })
}

export const imapPollingHandler: PollingProviderHandler = {
  provider: 'imap',
  label: 'IMAP',

  async pollWebhook(ctx: PollWebhookContext): Promise<PollOutcome> {
    const { webhookData, workflowData, requestId, logger } = ctx
    const webhookId = webhookData.id

    try {
      const config = getProviderConfig<ImapWebhookConfig>(webhookData.providerConfig)

      if (!config.host || !config.username || !config.password) {
        logger.error(`Missing IMAP credentials for webhook ${webhookId}`)
        await markWebhookFailed(webhookId, logger)
        return 'failure'
      }

      const resolvedConnection = await resolvePollingConnection(webhookData, workflowData, config)
      const client = await createSecureImapClient(resolvedConnection)

      let emails: Awaited<ReturnType<typeof fetchNewEmails>>['emails'] = []
      let latestUidByMailbox: Record<string, number> = {}
      let uidValidityByMailbox: Record<string, string> = {}

      try {
        await client.connect()

        const result = await fetchNewEmails(client, config, logger)
        const { firstPollSince } = result
        emails = result.emails
        latestUidByMailbox = result.latestUidByMailbox
        uidValidityByMailbox = result.uidValidityByMailbox

        const pollTimestamp = new Date().toISOString()

        if (!emails.length) {
          await updateImapState(
            webhookId,
            latestUidByMailbox,
            pollTimestamp,
            config,
            logger,
            uidValidityByMailbox
          )
          await markWebhookSuccess(webhookId, logger)
          logger.info(`No new emails found for webhook ${webhookId}`)
          await client.logout()
          return 'success'
        }

        logger.info(`Found ${emails.length} new emails for webhook ${webhookId}`)

        const { processedCount, failedCount, refusedAt } = await processEmails(
          emails,
          webhookData,
          workflowData,
          config,
          client,
          requestId,
          logger
        )

        if (refusedAt !== undefined) {
          // A refusal that holds until a person acts, after earlier emails completed: save each
          // mailbox's cursor right before the refused email, and pin the `since` window this
          // search used so it still reaches that email once the refusal lifts.
          await updateImapState(
            webhookId,
            highestUidByMailbox(emails.slice(0, refusedAt)),
            config.lastCheckedTimestamp ??
              new Date(firstPollSince.getTime() + SINCE_BUFFER_MS).toISOString(),
            config,
            logger,
            uidValidityByMailbox
          )
          await client.logout()
          await markWebhookSuccess(webhookId, logger)
          logger.info('Execution admission refused the webhook; left its items for a later poll', {
            webhookId,
          })
          return 'skipped'
        }

        await updateImapState(
          webhookId,
          latestUidByMailbox,
          pollTimestamp,
          config,
          logger,
          uidValidityByMailbox
        )

        await client.logout()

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
      } catch (innerError) {
        try {
          await client.logout()
        } catch {}
        throw innerError
      }
    } catch (error) {
      const skipped = skipUncountedPollFailure(error, logger, webhookId)
      if (skipped) return skipped
      logger.error(`Error processing IMAP webhook ${webhookId}`)
      await markWebhookFailed(webhookId, logger)
      return 'failure'
    }
  },
}

/** The highest UID among `emails` in each mailbox they come from. */
function highestUidByMailbox(emails: ReadonlyArray<{ uid: number; mailboxPath: string }>) {
  const highest: Record<string, number> = {}
  for (const { uid, mailboxPath } of emails) {
    highest[mailboxPath] = Math.max(uid, highest[mailboxPath] ?? 0)
  }
  return highest
}

async function updateImapState(
  webhookId: string,
  uidByMailbox: Record<string, number>,
  timestamp: string,
  config: ImapWebhookConfig,
  logger: Logger,
  uidValidityByMailbox: Record<string, string>
) {
  const existingUidByMailbox = config.lastProcessedUidByMailbox || {}
  const prevUidValidity = config.uidValidityByMailbox || {}

  const resetMailboxes = new Set(
    Object.entries(uidValidityByMailbox)
      .filter(
        ([mailbox, validity]) =>
          prevUidValidity[mailbox] !== undefined && prevUidValidity[mailbox] !== validity
      )
      .map(([mailbox]) => mailbox)
  )

  const mergedUidByMailbox: Record<string, number> = {}

  for (const [mailbox, uid] of Object.entries(existingUidByMailbox)) {
    if (!resetMailboxes.has(mailbox)) {
      mergedUidByMailbox[mailbox] = uid
    }
  }

  for (const [mailbox, uid] of Object.entries(uidByMailbox)) {
    if (resetMailboxes.has(mailbox)) {
      mergedUidByMailbox[mailbox] = uid
    } else {
      mergedUidByMailbox[mailbox] = Math.max(uid, mergedUidByMailbox[mailbox] || 0)
    }
  }

  await updateWebhookProviderConfig(
    webhookId,
    {
      lastProcessedUidByMailbox: mergedUidByMailbox,
      lastCheckedTimestamp: timestamp,
      uidValidityByMailbox,
    },
    logger
  )
}

async function fetchNewEmails(client: ImapFlow, config: ImapWebhookConfig, logger: Logger) {
  const emails: Array<{
    uid: number
    mailboxPath: string
    envelope: FetchMessageObject['envelope']
    bodyStructure: FetchMessageObject['bodyStructure']
    source?: Buffer
  }> = []

  const mailboxes = getMailboxesToCheck(config)
  const latestUidByMailbox: Record<string, number> = { ...(config.lastProcessedUidByMailbox || {}) }
  const uidValidityByMailbox: Record<string, string> = { ...(config.uidValidityByMailbox || {}) }

  const maxEmails = config.maxEmailsPerPoll || 25
  let totalEmailsCollected = 0
  /** One window for every mailbox, so a poll held by a refusal can save exactly what it searched. */
  const firstPollSince = new Date(Date.now() - FIRST_POLL_LOOKBACK_MS)

  for (const mailboxPath of mailboxes) {
    if (totalEmailsCollected >= maxEmails) break

    const mailboxEmails: typeof emails = []
    try {
      const mailbox = await client.mailboxOpen(mailboxPath)

      const currentUidValidity = mailbox.uidValidity.toString()
      const storedUidValidity = uidValidityByMailbox[mailboxPath]

      if (storedUidValidity && storedUidValidity !== currentUidValidity) {
        logger.warn(
          `UIDVALIDITY changed for ${mailboxPath} (${storedUidValidity} -> ${currentUidValidity}), discarding stored UID`
        )
        delete latestUidByMailbox[mailboxPath]
      }
      uidValidityByMailbox[mailboxPath] = currentUidValidity

      let searchCriteria: Record<string, unknown> = { unseen: true }
      if (config.searchCriteria) {
        if (typeof config.searchCriteria === 'object') {
          searchCriteria = config.searchCriteria
        } else if (typeof config.searchCriteria === 'string') {
          try {
            searchCriteria = JSON.parse(config.searchCriteria)
          } catch {
            logger.warn('Invalid search criteria JSON, using default')
          }
        }
      }

      const lastUidForMailbox = latestUidByMailbox[mailboxPath]

      if (lastUidForMailbox) {
        searchCriteria = { ...searchCriteria, uid: `${lastUidForMailbox + 1}:*` }
      }

      if (config.lastCheckedTimestamp) {
        const lastChecked = new Date(config.lastCheckedTimestamp)
        const bufferTime = new Date(lastChecked.getTime() - SINCE_BUFFER_MS)
        searchCriteria = { ...searchCriteria, since: bufferTime }
      } else {
        searchCriteria = { ...searchCriteria, since: firstPollSince }
      }

      let messageUids: number[] = []
      try {
        const searchResult = await client.search(searchCriteria, { uid: true })
        messageUids = searchResult === false ? [] : searchResult
      } catch {
        continue
      }

      if (messageUids.length === 0) continue

      messageUids.sort((a, b) => a - b)
      const remainingSlots = maxEmails - totalEmailsCollected
      const uidsToProcess = messageUids.slice(0, remainingSlots)

      for await (const msg of client.fetch(
        uidsToProcess,
        { uid: true, envelope: true, bodyStructure: true, source: true },
        { uid: true }
      )) {
        mailboxEmails.push({
          uid: msg.uid,
          mailboxPath,
          envelope: msg.envelope,
          bodyStructure: msg.bodyStructure,
          source: msg.source,
        })
        if (msg.uid > (latestUidByMailbox[mailboxPath] || 0)) {
          latestUidByMailbox[mailboxPath] = msg.uid
        }
        totalEmailsCollected++
      }
    } catch {
      logger.warn(`Error processing mailbox ${mailboxPath}`)
    }
    // Ascending UIDs, so a batch stopped by a refusal can save its cursor right before that email.
    emails.push(...mailboxEmails.sort((a, b) => a.uid - b.uid))
  }

  return { emails, latestUidByMailbox, uidValidityByMailbox, firstPollSince }
}

function getMailboxesToCheck(config: ImapWebhookConfig): string[] {
  if (!config.mailbox || (Array.isArray(config.mailbox) && config.mailbox.length === 0)) {
    return ['INBOX']
  }
  if (Array.isArray(config.mailbox)) {
    return config.mailbox
  }
  return [config.mailbox]
}

function parseEmailAddress(
  addr: { name?: string; address?: string } | { name?: string; address?: string }[] | undefined
): string {
  if (!addr) return ''
  if (Array.isArray(addr)) {
    return addr
      .map((a) => (a.name ? `${a.name} <${a.address}>` : a.address || ''))
      .filter(Boolean)
      .join(', ')
  }
  return addr.name ? `${addr.name} <${addr.address}>` : addr.address || ''
}

function extractTextFromSource(source: Buffer): { text: string; html: string } {
  const content = source.toString('utf-8')
  let text = ''
  let html = ''

  const parts = content.split(/--[^\r\n]+/)

  for (const part of parts) {
    const lowerPart = part.toLowerCase()

    if (lowerPart.includes('content-type: text/plain')) {
      const match = part.match(/\r?\n\r?\n([\s\S]*?)(?=\r?\n--|\r?\n\.\r?\n|$)/i)
      if (match) {
        text = match[1].trim()
        if (lowerPart.includes('quoted-printable')) {
          text = text
            .replace(/=\r?\n/g, '')
            .replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
        }
        if (lowerPart.includes('base64')) {
          try {
            text = Buffer.from(text.replace(/\s/g, ''), 'base64').toString('utf-8')
          } catch {}
        }
      }
    } else if (lowerPart.includes('content-type: text/html')) {
      const match = part.match(/\r?\n\r?\n([\s\S]*?)(?=\r?\n--|\r?\n\.\r?\n|$)/i)
      if (match) {
        html = match[1].trim()
        if (lowerPart.includes('quoted-printable')) {
          html = html
            .replace(/=\r?\n/g, '')
            .replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
        }
        if (lowerPart.includes('base64')) {
          try {
            html = Buffer.from(html.replace(/\s/g, ''), 'base64').toString('utf-8')
          } catch {}
        }
      }
    }
  }

  if (!text && !html) {
    const bodyMatch = content.match(/\r?\n\r?\n([\s\S]+)$/)
    if (bodyMatch) {
      text = bodyMatch[1].trim()
    }
  }

  return { text, html }
}

function extractAttachmentsFromSource(
  source: Buffer,
  bodyStructure: FetchMessageObject['bodyStructure']
): ImapAttachment[] {
  const attachments: ImapAttachment[] = []
  if (!bodyStructure) return attachments

  const content = source.toString('utf-8')
  const parts = content.split(/--[^\r\n]+/)

  for (const part of parts) {
    const lowerPart = part.toLowerCase()

    const dispositionMatch = part.match(
      /content-disposition:\s*attachment[^;]*;\s*filename="?([^"\r\n]+)"?/i
    )
    const filenameMatch = part.match(/name="?([^"\r\n]+)"?/i)
    const contentTypeMatch = part.match(/content-type:\s*([^;\r\n]+)/i)

    if (
      dispositionMatch ||
      (filenameMatch && !lowerPart.includes('text/plain') && !lowerPart.includes('text/html'))
    ) {
      const filename = dispositionMatch?.[1] || filenameMatch?.[1] || 'attachment'
      const mimeType = contentTypeMatch?.[1]?.trim() || 'application/octet-stream'

      const dataMatch = part.match(/\r?\n\r?\n([\s\S]*?)$/i)
      if (dataMatch) {
        const data = dataMatch[1].trim()

        if (lowerPart.includes('base64')) {
          try {
            const buffer = Buffer.from(data.replace(/\s/g, ''), 'base64')
            attachments.push({
              name: filename,
              data: buffer,
              mimeType,
              size: buffer.length,
            })
          } catch {}
        }
      }
    }
  }

  return attachments
}

function hasAttachmentsInBodyStructure(structure: FetchMessageObject['bodyStructure']): boolean {
  if (!structure) return false
  if (structure.disposition === 'attachment') return true
  if (structure.disposition === 'inline' && structure.dispositionParameters?.filename) return true
  if (structure.childNodes && Array.isArray(structure.childNodes)) {
    return structure.childNodes.some((child) => hasAttachmentsInBodyStructure(child))
  }
  return false
}

async function processEmails(
  emails: Array<{
    uid: number
    mailboxPath: string
    envelope: FetchMessageObject['envelope']
    bodyStructure: FetchMessageObject['bodyStructure']
    source?: Buffer
  }>,
  webhookData: PollWebhookContext['webhookData'],
  workflowData: PollWebhookContext['workflowData'],
  config: ImapWebhookConfig,
  client: ImapFlow,
  requestId: string,
  logger: Logger
) {
  let processedCount = 0
  let failedCount = 0

  let currentOpenMailbox: string | null = null
  const lockState: { lock: MailboxLockObject | null } = { lock: null }

  try {
    for (const [index, email] of emails.entries()) {
      try {
        await pollingIdempotency.executeWithIdempotency(
          'imap',
          `${webhookData.id}:${email.mailboxPath}:${email.uid}`,
          async () => {
            const envelope = email.envelope

            const { text: bodyText, html: bodyHtml } = email.source
              ? extractTextFromSource(email.source)
              : { text: '', html: '' }

            let attachments: ImapAttachment[] = []
            const hasAttachments = hasAttachmentsInBodyStructure(email.bodyStructure)

            if (config.includeAttachments && hasAttachments && email.source) {
              attachments = extractAttachmentsFromSource(email.source, email.bodyStructure)
            }

            const simplifiedEmail: SimplifiedImapEmail = {
              uid: String(email.uid),
              messageId: envelope?.messageId || '',
              subject: envelope?.subject || '[No Subject]',
              from: parseEmailAddress(envelope?.from),
              to: parseEmailAddress(envelope?.to),
              cc: parseEmailAddress(envelope?.cc),
              date: envelope?.date ? new Date(envelope.date).toISOString() : null,
              bodyText,
              bodyHtml,
              mailbox: email.mailboxPath,
              hasAttachments,
              attachments,
            }

            const payload: ImapWebhookPayload = {
              messageId: simplifiedEmail.messageId,
              subject: simplifiedEmail.subject,
              from: simplifiedEmail.from,
              to: simplifiedEmail.to,
              cc: simplifiedEmail.cc,
              date: simplifiedEmail.date,
              bodyText: simplifiedEmail.bodyText,
              bodyHtml: simplifiedEmail.bodyHtml,
              mailbox: simplifiedEmail.mailbox,
              hasAttachments: simplifiedEmail.hasAttachments,
              attachments: simplifiedEmail.attachments,
              email: simplifiedEmail,
              timestamp: new Date().toISOString(),
            }

            const result = await processPolledWebhookEvent(
              webhookData,
              workflowData,
              payload,
              requestId
            )

            if (!result.success) {
              throwIfAdmissionRefused(result)
              logger.error(
                `Failed to process webhook for email ${email.uid}:`,
                result.statusCode,
                result.error
              )
              throw new Error(`Webhook processing failed (${result.statusCode}): ${result.error}`)
            }

            if (config.markAsRead) {
              try {
                if (currentOpenMailbox !== email.mailboxPath) {
                  if (lockState.lock) {
                    lockState.lock.release()
                    lockState.lock = null
                  }
                  lockState.lock = await client.getMailboxLock(email.mailboxPath)
                  currentOpenMailbox = email.mailboxPath
                }
                await client.messageFlagsAdd(email.uid, ['\\Seen'], { uid: true })
              } catch {
                logger.warn(`Failed to mark message ${email.uid} as read`)
              }
            }

            return { emailUid: email.uid, processed: true }
          }
        )

        logger.info(
          `Successfully processed email ${email.uid} from ${email.mailboxPath} for webhook ${webhookData.id}`
        )
        processedCount++
      } catch (error) {
        if (holdsCursorPastCompletedItems(error)) throw error
        if (isUncountedPollFailure(error)) {
          if (processedCount === 0) throw error
          return { processedCount, failedCount, refusedAt: index }
        }
        logger.error(`Error processing email ${email.uid}`)
        failedCount++
      }
    }
  } finally {
    if (lockState.lock) {
      try {
        lockState.lock.release()
      } catch {}
    }
  }

  return { processedCount, failedCount, refusedAt: undefined }
}
