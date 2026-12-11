import type { Logger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { pollingIdempotency } from '@/lib/core/idempotency/service'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { readCanonicalTriggerValue } from '@/lib/webhooks/polling/canonical'
import {
  getProviderConfig,
  type PollingProviderHandler,
  type PollOutcome,
  type PollWebhookContext,
} from '@/lib/webhooks/polling/types'
import {
  isUncountedPollFailure,
  markWebhookFailed,
  markWebhookSuccess,
  PollFetchError,
  readPollRetryAfterMs,
  recordPollSourceFailure,
  resolveOAuthCredential,
  skipUncountedPollFailure,
  throwIfAdmissionRefused,
  updateWebhookProviderConfig,
} from '@/lib/webhooks/polling/utils'
import { processPolledWebhookEvent } from '@/lib/webhooks/processor'

const MAX_ROWS_PER_POLL = 100

/** Maximum number of leading rows to scan when auto-detecting the header row. */
const HEADER_SCAN_ROWS = 10

/** Columns A-Z: header rows were read only this far before they were read in full. */
const LEGACY_HEADER_COLUMNS = 26

type ValueRenderOption = 'FORMATTED_VALUE' | 'UNFORMATTED_VALUE' | 'FORMULA'
type DateTimeRenderOption = 'SERIAL_NUMBER' | 'FORMATTED_STRING'

interface GoogleSheetsWebhookConfig {
  spreadsheetId?: string
  manualSpreadsheetId?: string
  sheetName?: string
  manualSheetName?: string
  valueRenderOption?: ValueRenderOption
  dateTimeRenderOption?: DateTimeRenderOption
  /** 1-indexed row number of the last row seeded or processed. */
  lastIndexChecked?: number
  lastModifiedTime?: string
  lastCheckedTimestamp?: string
  maxRowsPerPoll?: number
}

interface GoogleSheetsWebhookPayload {
  row: Record<string, string> | null
  rawRow: string[]
  headers: string[]
  rowNumber: number
  spreadsheetId: string
  sheetName: string
  timestamp: string
}

export const googleSheetsPollingHandler: PollingProviderHandler = {
  provider: 'google-sheets',
  label: 'Google Sheets',

  async pollWebhook(ctx: PollWebhookContext): Promise<PollOutcome> {
    const { webhookData, workflowData, requestId, logger } = ctx
    const webhookId = webhookData.id
    const pollStartedAt = Date.now()

    try {
      const accessToken = await resolveOAuthCredential(webhookData, 'google-sheets', requestId)

      const config = getProviderConfig<GoogleSheetsWebhookConfig>(webhookData.providerConfig)
      // Canonical keys (`spreadsheetId`/`sheetName`) first; the `manual*` keys are a transitional
      // basic-first fallback for configs deployed before the canonical key existed.
      const spreadsheetId = readCanonicalTriggerValue(
        config.spreadsheetId,
        config.manualSpreadsheetId
      )
      const sheetName = readCanonicalTriggerValue(config.sheetName, config.manualSheetName)
      const now = new Date()

      if (!spreadsheetId || !sheetName) {
        logger.error(`Missing spreadsheetId or sheetName for webhook ${webhookId}`)
        await markWebhookFailed(webhookId, logger)
        return 'failure'
      }

      const { unchanged: skipPoll, currentModifiedTime } = await isDriveFileUnchanged(
        accessToken,
        spreadsheetId,
        config.lastModifiedTime,
        logger
      )

      if (skipPoll) {
        await updateWebhookProviderConfig(
          webhookId,
          { lastCheckedTimestamp: now.toISOString() },
          logger
        )
        await markWebhookSuccess(webhookId, logger)
        logger.info(`Sheet not modified since last poll for webhook ${webhookId}`)
        return 'success'
      }

      const valueRender = config.valueRenderOption || 'FORMATTED_VALUE'
      const dateTimeRender = config.dateTimeRenderOption || 'SERIAL_NUMBER'

      const {
        rowCount: currentRowCount,
        headers,
        headerRowIndex,
      } = await fetchSheetState(accessToken, spreadsheetId, sheetName, valueRender, dateTimeRender)

      // First poll: seed state, emit nothing
      if (config.lastIndexChecked === undefined) {
        await updateWebhookProviderConfig(
          webhookId,
          {
            lastIndexChecked: currentRowCount,
            lastModifiedTime: currentModifiedTime ?? config.lastModifiedTime,
            lastCheckedTimestamp: now.toISOString(),
          },
          logger
        )
        await markWebhookSuccess(webhookId, logger)
        logger.info(`First poll for webhook ${webhookId}, seeded row index: ${currentRowCount}`)
        return 'success'
      }

      if (currentRowCount <= config.lastIndexChecked) {
        if (currentRowCount < config.lastIndexChecked) {
          logger.warn(
            `Row count decreased from ${config.lastIndexChecked} to ${currentRowCount} for webhook ${webhookId}`
          )
        }
        await updateWebhookProviderConfig(
          webhookId,
          {
            lastIndexChecked: currentRowCount,
            lastModifiedTime: currentModifiedTime ?? config.lastModifiedTime,
            lastCheckedTimestamp: now.toISOString(),
          },
          logger
        )
        await markWebhookSuccess(webhookId, logger)
        logger.info(`No new rows for webhook ${webhookId}`)
        return 'success'
      }

      const newRowCount = currentRowCount - config.lastIndexChecked
      const maxRows = config.maxRowsPerPoll || MAX_ROWS_PER_POLL
      const rowsToFetch = Math.min(newRowCount, maxRows)
      const startRow = config.lastIndexChecked + 1
      const endRow = config.lastIndexChecked + rowsToFetch

      // Skip past the header row (and any blank rows above it) so it is never
      // emitted as a data event.
      const adjustedStartRow =
        headerRowIndex > 0 ? Math.max(startRow, headerRowIndex + 1) : startRow

      logger.info(
        `Found ${newRowCount} new rows for webhook ${webhookId}, processing rows ${adjustedStartRow}-${endRow}`
      )

      // Entire batch is header/blank rows — advance pointer and skip fetch.
      if (adjustedStartRow > endRow) {
        const hasRemainingRows = rowsToFetch < newRowCount
        await updateWebhookProviderConfig(
          webhookId,
          {
            lastIndexChecked: config.lastIndexChecked + rowsToFetch,
            lastModifiedTime: hasRemainingRows
              ? config.lastModifiedTime
              : (currentModifiedTime ?? config.lastModifiedTime),
            lastCheckedTimestamp: now.toISOString(),
          },
          logger
        )
        await markWebhookSuccess(webhookId, logger)
        logger.info(
          `Batch ${startRow}-${endRow} contained only header/blank rows for webhook ${webhookId}, advancing pointer`
        )
        return 'success'
      }

      const newRows = await fetchRowRange(
        accessToken,
        spreadsheetId,
        sheetName,
        adjustedStartRow,
        endRow,
        valueRender,
        dateTimeRender
      )

      const { processedCount, failedCount } = await processRows(
        newRows,
        headers,
        adjustedStartRow,
        spreadsheetId,
        sheetName,
        webhookData,
        workflowData,
        requestId,
        logger
      )

      const rowsAdvanced = failedCount > 0 ? 0 : rowsToFetch
      const newLastIndexChecked = config.lastIndexChecked + rowsAdvanced
      const hasRemainingOrFailed = rowsAdvanced < newRowCount
      await updateWebhookProviderConfig(
        webhookId,
        {
          lastIndexChecked: newLastIndexChecked,
          lastModifiedTime: hasRemainingOrFailed
            ? config.lastModifiedTime
            : (currentModifiedTime ?? config.lastModifiedTime),
          lastCheckedTimestamp: now.toISOString(),
        },
        logger
      )

      if (failedCount > 0 && processedCount === 0) {
        await markWebhookFailed(webhookId, logger)
        logger.warn(`All ${failedCount} rows failed to process for webhook ${webhookId}`)
        return 'failure'
      }

      await markWebhookSuccess(webhookId, logger)
      logger.info(
        `Successfully processed ${processedCount} rows for webhook ${webhookId}${failedCount > 0 ? ` (${failedCount} failed)` : ''}`
      )
      return 'success'
    } catch (error) {
      const skipped = skipUncountedPollFailure(error, logger, webhookId)
      if (skipped) return skipped
      await recordPollSourceFailure(
        webhookData,
        pollStartedAt,
        error,
        `Error processing Google Sheets webhook ${webhookId}:`,
        logger
      )
      return 'failure'
    }
  },
}

async function isDriveFileUnchanged(
  accessToken: string,
  spreadsheetId: string,
  lastModifiedTime: string | undefined,
  logger: Logger
): Promise<{ unchanged: boolean; currentModifiedTime?: string }> {
  try {
    const currentModifiedTime = await getDriveFileModifiedTime(accessToken, spreadsheetId)
    if (!lastModifiedTime || !currentModifiedTime) {
      return { unchanged: false, currentModifiedTime }
    }
    return { unchanged: currentModifiedTime === lastModifiedTime, currentModifiedTime }
  } catch {
    logger.warn('Drive modifiedTime check failed, proceeding with Sheets API')
    return { unchanged: false }
  }
}

async function getDriveFileModifiedTime(
  accessToken: string,
  fileId: string
): Promise<string | undefined> {
  try {
    const response = await outboundFetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?fields=modifiedTime`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    )
    if (!response.ok) return undefined
    const data = await response.json()
    return data.modifiedTime as string | undefined
  } catch {
    return undefined
  }
}

/**
 * Reads the row count, the auto-detected headers, and the 1-indexed header row number in a single
 * `values:batchGet` call (one request against the per-user read quota).
 *
 * The row count and the header row come from columns A–Z: the Sheets API omits trailing empty
 * rows, so `rows.length` is the last non-empty row there. Header detection scans the first
 * {@link HEADER_SCAN_ROWS} rows for the first non-empty one and returns `headerRowIndex = 0` when
 * none is found. The header cells themselves come from the full width of those first rows, so a
 * sheet wider than column Z keeps the names of its later columns.
 */
async function fetchSheetState(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  valueRenderOption: ValueRenderOption,
  dateTimeRenderOption: DateTimeRenderOption
): Promise<{ rowCount: number; headers: string[]; headerRowIndex: number }> {
  const params = new URLSearchParams({
    majorDimension: 'ROWS',
    fields: 'valueRanges.values',
    valueRenderOption,
    dateTimeRenderOption,
  })
  params.append('ranges', sheetRange(sheetName, 'A:Z'))
  params.append('ranges', sheetRange(sheetName, `1:${HEADER_SCAN_ROWS}`))
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchGet?${params.toString()}`

  const response = await outboundFetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (!response.ok) {
    const status = response.status
    const errorData = await response.json().catch(() => ({}))
    if (status === 403 || status === 429) {
      throw new PollFetchError(
        `Sheets API error ${status}: ${JSON.stringify(errorData)}`,
        status,
        readPollRetryAfterMs(response.headers.get('retry-after'), '')
      )
    }
    throw new Error(
      `Failed to fetch sheet state: ${status} ${response.statusText} - ${JSON.stringify(errorData)}`
    )
  }

  const data = await response.json()
  const valueRanges = (data.valueRanges as { values?: string[][] }[] | undefined) ?? []
  const rows = valueRanges[0]?.values ?? []
  const leadingRows = valueRanges[1]?.values ?? []
  const rowCount = rows.length

  let headers: string[] = []
  let headerRowIndex = 0
  for (let i = 0; i < Math.min(rows.length, HEADER_SCAN_ROWS); i++) {
    const row = rows[i]
    if (row?.some((cell) => cell !== '')) {
      headers = leadingRows[i] ?? row
      headerRowIndex = i + 1
      break
    }
  }

  return { rowCount, headers, headerRowIndex }
}

/**
 * An A1 range on the named sheet. The title is quoted (with any `'` doubled): Sheets requires
 * quotes for titles with spaces or special characters and accepts them on any title. A name
 * typed already quoted is used as given.
 */
function sheetRange(sheetName: string, cells: string): string {
  const quoted =
    sheetName.length > 1 && sheetName.startsWith("'") && sheetName.endsWith("'")
      ? sheetName
      : `'${sheetName.replace(/'/g, "''")}'`
  return `${quoted}!${cells}`
}

async function fetchRowRange(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  startRow: number,
  endRow: number,
  valueRenderOption: ValueRenderOption,
  dateTimeRenderOption: DateTimeRenderOption
): Promise<string[][]> {
  const params = new URLSearchParams({
    fields: 'values',
    valueRenderOption,
    dateTimeRenderOption,
  })
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(sheetRange(sheetName, `${startRow}:${endRow}`))}?${params.toString()}`

  const response = await outboundFetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (!response.ok) {
    const status = response.status
    const errorData = await response.json().catch(() => ({}))
    if (status === 403 || status === 429) {
      throw new PollFetchError(
        `Sheets API error ${status}: ${JSON.stringify(errorData)}`,
        status,
        readPollRetryAfterMs(response.headers.get('retry-after'), '')
      )
    }
    throw new Error(
      `Failed to fetch rows ${startRow}-${endRow}: ${status} ${response.statusText} - ${JSON.stringify(errorData)}`
    )
  }

  const data = await response.json()
  return (data.values as string[][]) ?? []
}

async function processRows(
  rows: string[][],
  headers: string[],
  startRowIndex: number,
  spreadsheetId: string,
  sheetName: string,
  webhookData: PollWebhookContext['webhookData'],
  workflowData: PollWebhookContext['workflowData'],
  requestId: string,
  logger: Logger
): Promise<{ processedCount: number; failedCount: number }> {
  let processedCount = 0
  let failedCount = 0

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const rowNumber = startRowIndex + i

    // Skip empty rows — don't fire a workflow run with no data.
    if (!row || row.length === 0) {
      logger.info(`Skipping empty row ${rowNumber} for webhook ${webhookData.id}`)
      continue
    }

    try {
      await pollingIdempotency.executeWithIdempotency(
        'google-sheets',
        `${webhookData.id}:${spreadsheetId}:${sheetName}:row${rowNumber}`,
        async () => {
          let mappedRow: Record<string, string> | null = null
          if (headers.length > 0) {
            mappedRow = {}
            for (let j = 0; j < headers.length; j++) {
              mappedRow[headers[j] || `Column ${j + 1}`] = row[j] ?? ''
            }
            for (let j = headers.length; j < row.length; j++) {
              mappedRow[`Column ${j + 1}`] = row[j] ?? ''
            }
            // Headers used to stop at column Z, so saved references to later columns read `Column N`.
            for (let j = LEGACY_HEADER_COLUMNS; j < headers.length; j++) {
              const legacyKey = `Column ${j + 1}`
              if (headers[j] && !(legacyKey in mappedRow)) mappedRow[legacyKey] = row[j] ?? ''
            }
          }

          const payload: GoogleSheetsWebhookPayload = {
            row: mappedRow,
            rawRow: row,
            headers,
            rowNumber,
            spreadsheetId,
            sheetName,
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
              `Failed to process webhook for row ${rowNumber}:`,
              result.statusCode,
              result.error
            )
            throw new Error(`Webhook processing failed (${result.statusCode}): ${result.error}`)
          }

          return { rowNumber, processed: true }
        }
      )

      logger.info(`Successfully processed row ${rowNumber} for webhook ${webhookData.id}`)
      processedCount++
    } catch (error) {
      if (isUncountedPollFailure(error) && processedCount === 0) throw error
      const errorMessage = getErrorMessage(error, 'Unknown error')
      logger.error(`Error processing row ${rowNumber}:`, errorMessage)
      failedCount++
    }
  }

  return { processedCount, failedCount }
}
