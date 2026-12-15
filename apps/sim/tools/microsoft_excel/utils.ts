import { createLogger } from '@sim/logger'
import { toRecord } from '@sim/utils/object'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { validatePathSegment } from '@/lib/core/security/input-validation'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type { ExcelCellValue } from '@/tools/microsoft_excel/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('MicrosoftExcelUtils')

/**
 * Extract a developer-readable message from a parsed Microsoft Graph error body.
 * Graph errors follow the documented shape:
 *   { error: { code, message, innerError: { code, message, ... }, details: [...] } }
 * See https://learn.microsoft.com/en-us/graph/errors
 *
 * Walks the nested innerError chain (capped at depth 5) and appends details[].message.
 * Returns undefined when no message-like field is present so callers can fall back.
 */
export function parseGraphErrorFromData(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined

  const root = (
    data as {
      error?: {
        code?: unknown
        message?: unknown
        innerError?: unknown
        innererror?: unknown
        details?: unknown
      }
    }
  ).error
  if (root && typeof root === 'object') {
    const messages: string[] = []
    if (typeof root.message === 'string' && root.message.trim()) {
      messages.push(root.message.trim())
    }

    // Walk the (possibly nested) innerError chain. Spec uses `innererror`
    // but Graph commonly returns `innerError` — accept both.
    let inner: any = (root as any).innererror ?? (root as any).innerError
    let depth = 0
    while (inner && depth < 5) {
      if (typeof inner.message === 'string' && inner.message.trim()) {
        const msg = inner.message.trim()
        if (!messages.includes(msg)) messages.push(msg)
      }
      inner = inner.innererror ?? inner.innerError
      depth++
    }

    if (Array.isArray((root as any).details)) {
      for (const detail of (root as any).details) {
        if (detail && typeof detail.message === 'string' && detail.message.trim()) {
          const msg = detail.message.trim()
          if (!messages.includes(msg)) messages.push(msg)
        }
      }
    }

    if (messages.length > 0) return messages.join(' — ')

    if (typeof root.code === 'string' && root.code.trim()) {
      return root.code.trim()
    }
  }

  const topMessage = (data as { message?: unknown }).message
  if (typeof topMessage === 'string' && topMessage.trim()) {
    return topMessage.trim()
  }

  return undefined
}

/** Top-level Graph error code followed by each nested innerError code, capped at depth 5 like {@link parseGraphErrorFromData}. */
function collectGraphErrorCodes(data: unknown): string[] {
  const codes: string[] = []
  const root = toRecord(toRecord(data).error)
  if (typeof root.code === 'string' && root.code.trim()) codes.push(root.code.trim())
  let inner: unknown = root.innererror ?? root.innerError
  for (let depth = 0; inner && typeof inner === 'object' && depth < 5; depth++) {
    const record = toRecord(inner)
    if (typeof record.code === 'string' && record.code.trim()) codes.push(record.code.trim())
    inner = record.innererror ?? record.innerError
  }
  return codes
}

/**
 * Explains Excel workbook errors in plain words, keeping the provider message.
 * Session codes are listed at https://learn.microsoft.com/en-us/graph/workbook-error-handling:
 * every `invalidSession*` code means this session cannot be used again. A new session resumes the
 * work after `invalidSessionReCreatable` (a missing, expired, or transiently broken session) and
 * may after `invalidSessionUnexpected` or `invalidSessionAuthentication`; for the rest, such as a
 * locked or unsupported workbook, it would not help, so only the provider message is shown.
 */
export function formatExcelGraphError(data: unknown, status?: number): string | undefined {
  const providerMessage = parseGraphErrorFromData(data)
  const codes = collectGraphErrorCodes(data).map((code) => code.toLowerCase())
  let hint: string | undefined
  if (codes.includes('invalidsessionrecreatable')) {
    hint =
      'The workbook session expired or hit a temporary error. Sessions expire after about 5 minutes without requests (about 7 minutes when changes are not saved). Create a new session, or omit Session ID.'
  } else if (
    codes.includes('invalidsessionunexpected') ||
    codes.includes('invalidsessionauthentication')
  ) {
    hint = 'The workbook session can no longer be used. Create a new session, or omit Session ID.'
  } else if (codes.some((code) => code.startsWith('invalidsession'))) {
    hint = 'The workbook session can no longer be used; see the Microsoft Graph message.'
  } else if (status === 403 && codes.includes('accessdenied')) {
    hint =
      'If this workbook is in a SharePoint library and the Excel account was connected before Sim asked for SharePoint write access, reconnect it to grant that access.'
  }
  if (!hint) return providerMessage
  return providerMessage ? `${hint} Microsoft Graph: ${providerMessage}` : hint
}

/**
 * Parse a Microsoft Graph error response body into a string message.
 * Used by API routes that have a Response object rather than parsed data.
 */
export function parseGraphErrorMessage(
  status: number,
  statusText: string,
  errorText: string
): string {
  try {
    const data = JSON.parse(errorText)
    const message = parseGraphErrorFromData(data)
    if (message) {
      // If the only thing we found was the bare error code, append status for context.
      const root = data?.error
      if (
        root &&
        message === root.code?.trim?.() &&
        !(typeof root.message === 'string' && root.message.trim())
      ) {
        return `${message} (${status} ${statusText})`
      }
      return message
    }
  } catch {
    if (errorText?.trim()) return errorText.trim()
  }

  return statusText ? `${status} ${statusText}` : `Microsoft Graph request failed (${status})`
}

/** Error-body text variant of {@link formatExcelGraphError} for requests made inside a tool. */
export function formatExcelGraphErrorText(
  status: number,
  statusText: string,
  errorText: string
): string {
  const fallback = parseGraphErrorMessage(status, statusText, errorText)
  try {
    const data: unknown = JSON.parse(errorText)
    const message = formatExcelGraphError(data, status)
    if (message && message !== parseGraphErrorFromData(data)) return message
  } catch {}
  return fallback
}

/**
 * Read an error response body and produce a developer-readable message.
 * Safely handles non-JSON bodies and read failures. Used by internal API routes.
 */
export async function extractGraphError(response: Response): Promise<string> {
  const errorText = await response.text().catch(() => '')
  return parseGraphErrorMessage(response.status, response.statusText, errorText)
}

/**
 * Escape a string for use inside an OData single-quoted literal (e.g. a
 * `worksheets('...')` or `tables('...')` key). OData escapes an embedded single
 * quote by doubling it, so a name like `O'Brien` becomes `O''Brien`; without this
 * the apostrophe terminates the literal early and breaks the request URL.
 * `encodeURIComponent` leaves apostrophes untouched, so the doubling must happen here.
 */
export function escapeODataString(value: string): string {
  return value.replace(/'/g, "''")
}

/** Pattern for Microsoft Graph item/drive IDs: alphanumeric, hyphens, underscores, and ! (for SharePoint b!<base64> format) */
export const GRAPH_ID_PATTERN = /^[a-zA-Z0-9!_-]+$/

/**
 * Returns the Graph API base path for an Excel item.
 * When driveId is provided, uses /drives/{driveId}/items/{itemId} (SharePoint/shared drives).
 * When driveId is omitted or null, uses /me/drive/items/{itemId} (the user’s default drive).
 */
export function getItemBasePath(spreadsheetId: string, driveId?: string | null): string {
  spreadsheetId = spreadsheetId.trim()
  if (typeof driveId === 'string' && !driveId.trim()) {
    throw new Error('driveId must not be blank when provided')
  }
  driveId = driveId?.trim()
  const spreadsheetValidation = validatePathSegment(spreadsheetId, {
    paramName: 'spreadsheetId',
    customPattern: GRAPH_ID_PATTERN,
  })
  if (!spreadsheetValidation.isValid) {
    throw new Error(spreadsheetValidation.error)
  }

  if (driveId) {
    const driveValidation = validatePathSegment(driveId, {
      paramName: 'driveId',
      customPattern: GRAPH_ID_PATTERN,
    })
    if (!driveValidation.isValid) {
      throw new Error(driveValidation.error)
    }
    return microsoftGraphUrl(
      `/v1.0/drives/${safeUrlPathSegment(driveId, 'driveId')}/items/${safeUrlPathSegment(spreadsheetId, 'spreadsheetId')}`
    )
  }
  return microsoftGraphUrl(
    `/v1.0/me/drive/items/${safeUrlPathSegment(spreadsheetId, 'spreadsheetId')}`
  )
}

/**
 * Resolves a worksheet name and cell address from either an explicit sheet name
 * plus address, or a combined "Sheet1!A1:B2" range string.
 *
 * - When `sheetName` is provided, `address` is treated as a bare cell address (e.g. "A1:B2").
 * - When `sheetName` is omitted, `address` must be a combined "Sheet1!A1:B2" range.
 *
 * Throws when a worksheet name cannot be determined or the combined format is invalid.
 */
export function resolveSheetAndAddress(
  address: string | undefined,
  sheetName?: string
): { sheetName: string; address: string } {
  const trimmedAddress = address?.trim()
  if (!trimmedAddress) {
    throw new Error('A cell range is required (e.g., "A1:B2" or "Sheet1!A1:B2")')
  }

  const trimmedSheet = sheetName?.trim()
  if (trimmedSheet) {
    return { sheetName: trimmedSheet, address: trimmedAddress }
  }

  const match = trimmedAddress.match(/^(?:'((?:[^']|'')+)'|([^!]+))!(.+)$/)
  if (!match) {
    throw new Error(
      `Invalid range format: "${address}". Provide a sheet name, or use the combined format "Sheet1!A1:B2"`
    )
  }

  return { sheetName: match[1]?.replace(/''/g, "'") ?? match[2], address: match[3] }
}

/**
 * Builds the Graph API URL for a worksheet range object, resolving the sheet name
 * from either an explicit `sheetName` param or a combined "Sheet1!A1:B2" address.
 * The returned URL has no trailing segment, so callers append `/clear`, `/sort/apply`,
 * `/format/fill`, `/format/font`, or nothing for the range object itself.
 */
export function buildWorksheetRangeUrl(
  basePath: string,
  address: string | undefined,
  sheetName?: string
): string {
  const resolved = resolveSheetAndAddress(address, sheetName)
  const encodedSheet = encodeURIComponent(escapeODataString(resolved.sheetName))
  const encodedAddress = encodeURIComponent(escapeODataString(resolved.address))
  return `${basePath}/workbook/worksheets('${encodedSheet}')/range(address='${encodedAddress}')`
}

export function trimTrailingEmptyRowsAndColumns(matrix: ExcelCellValue[][]): ExcelCellValue[][] {
  if (!Array.isArray(matrix) || matrix.length === 0) return []

  const isEmptyValue = (v: ExcelCellValue) => v === null || v === ''

  let lastNonEmptyRowIndex = -1
  for (let r = 0; r < matrix.length; r++) {
    const row = matrix[r] || []
    const hasData = row.some((cell: ExcelCellValue) => !isEmptyValue(cell))
    if (hasData) lastNonEmptyRowIndex = r
  }

  if (lastNonEmptyRowIndex === -1) return []

  const trimmedRows = matrix.slice(0, lastNonEmptyRowIndex + 1)

  let lastNonEmptyColIndex = -1
  for (let r = 0; r < trimmedRows.length; r++) {
    const row = trimmedRows[r] || []
    for (let c = 0; c < row.length; c++) {
      if (!isEmptyValue(row[c])) {
        if (c > lastNonEmptyColIndex) lastNonEmptyColIndex = c
      }
    }
  }

  if (lastNonEmptyColIndex === -1) return []

  return trimmedRows.map((row) => (row || []).slice(0, lastNonEmptyColIndex + 1))
}

/**
 * Fetches the browser-accessible web URL for an Excel spreadsheet.
 * This URL can be opened in a browser if the user is logged into OneDrive/Microsoft,
 * unlike the Graph API URL which requires an access token.
 */
export async function getSpreadsheetWebUrl(
  spreadsheetId: string,
  accessToken: string,
  driveId?: string,
  signal?: AbortSignal
): Promise<string> {
  const basePath = getItemBasePath(spreadsheetId, driveId)
  try {
    const response = await outboundFetch(`${basePath}?$select=id,webUrl`, {
      signal,
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    })

    if (!response.ok) {
      logger.warn('Failed to fetch spreadsheet webUrl, using Graph API URL as fallback', {
        spreadsheetId,
        status: response.status,
      })
      await response.body?.cancel()
      return basePath
    }

    const data = toRecord(
      JSON.parse(
        await readResponseTextWithLimit(response, {
          maxBytes: 65536,
          label: 'Excel workbook metadata',
          signal,
        })
      )
    )
    return typeof data.webUrl === 'string' && data.webUrl.trim() ? data.webUrl : basePath
  } catch (error) {
    signal?.throwIfAborted()
    logger.warn('Error fetching spreadsheet webUrl, using Graph API URL as fallback', {
      spreadsheetId,
      error,
    })
    return basePath
  }
}
