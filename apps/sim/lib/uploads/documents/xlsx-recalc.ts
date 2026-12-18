import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import type JSZip from 'jszip'
import { isDocSandboxEnabled } from '@/lib/core/config/env-flags'
import { CodeLanguage } from '@/lib/execution/languages'
import { executeInSandbox } from '@/lib/execution/remote-sandbox'
import { openOfficeArchive } from '@/lib/file-parsers/office-archive'
import { readXmlPart } from '@/lib/file-parsers/office-text'
import { assertOoxmlArchiveWithinLimits } from '@/lib/file-parsers/zip-guard'
import { getFileExtension } from '@/lib/uploads/utils/file'

const logger = createLogger('XlsxRecalc')

const RECALC_TIMEOUT_MS = 120_000
const WORKBOOK_SANDBOX_PATH = '/home/user/workbook.xlsx'

/**
 * Python that recalculates the workbook at `path` in place with headless LibreOffice, which
 * evaluates formulas on load and saves their results. openpyxl, the usual way code writes a
 * workbook, saves formulas without results, so Excel shows them only after recalculating and
 * every other viewer shows empty cells. Best-effort: if LibreOffice fails, the workbook is left
 * as it was.
 */
export function xlsxRecalcScript(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return `
import subprocess as __sim_sp, shutil as __sim_sh, os as __sim_os
try:
    __sim_os.makedirs("/home/user/__recalc", exist_ok=True)
    __sim_sp.run(
        ["soffice", "--headless", "--convert-to", "xlsx", "--outdir", "/home/user/__recalc", ${JSON.stringify(path)}],
        check=True, timeout=120, capture_output=True,
    )
    __sim_sh.move(${JSON.stringify(`/home/user/__recalc/${name}`)}, ${JSON.stringify(path)})
except Exception as __sim_recalc_err:
    print("xlsx recalc skipped:", __sim_recalc_err)
`.trim()
}

/**
 * A cell element and its content. The content never runs into another cell, so a self-closing
 * `<c/>` matches nothing and malformed XML (cells never closed) scans in linear time.
 */
const CELL = /<c(\s[^<>]*)?>((?:[^<]|<(?!\/?c[\s/>]))*)<\/c>/g
const FORMULA = /<f[\s/>]/
const SAVED_VALUE = /<v>[^<]/
const STRING_RESULT = /\st="str"/

/** Opens an Office archive after checking its directory is within limits; throws when it is not one. */
async function openWorkbook(workbook: Buffer): Promise<JSZip> {
  assertOoxmlArchiveWithinLimits(workbook)
  return openOfficeArchive(workbook)
}

/**
 * Whether any worksheet has a formula cell saved without its result. openpyxl writes such a cell
 * with an empty `<v></v>`; a formula whose result is empty text is marked `t="str"` instead.
 */
async function hasUncalculatedFormulas(workbook: Buffer): Promise<boolean> {
  const zip = await openWorkbook(workbook)
  const sheets = Object.keys(zip.files).filter((path) => /^xl\/worksheets\/[^/]+\.xml$/.test(path))
  for (const path of sheets) {
    const xml = (await readXmlPart(zip, path)) ?? ''
    for (const [, attributes = '', body] of xml.matchAll(CELL)) {
      if (FORMULA.test(body) && !SAVED_VALUE.test(body) && !STRING_RESULT.test(attributes)) {
        return true
      }
    }
  }
  return false
}

/**
 * The workbook with its formula results saved, for an `.xlsx` the agent wrote with code. A
 * workbook whose formulas already carry results, any other file, and any failure return the
 * input unchanged: the recalculation only adds what viewers need and never costs the file. A
 * cancelled request stops the recalculation and throws, so nothing is saved after it.
 */
export async function withCalculatedFormulas(
  buffer: Buffer,
  fileName: string,
  signal?: AbortSignal
): Promise<Buffer> {
  if (!isDocSandboxEnabled || getFileExtension(fileName) !== 'xlsx') return buffer
  try {
    if (!(await hasUncalculatedFormulas(buffer))) return buffer
    const result = await executeInSandbox({
      code: xlsxRecalcScript(WORKBOOK_SANDBOX_PATH),
      language: CodeLanguage.Python,
      timeoutMs: RECALC_TIMEOUT_MS,
      sandboxFiles: [
        { path: WORKBOOK_SANDBOX_PATH, content: buffer.toString('base64'), encoding: 'base64' },
      ],
      outputSandboxPath: WORKBOOK_SANDBOX_PATH,
      sandboxKind: 'doc',
      signal,
    })
    signal?.throwIfAborted()
    if (!result.exportedFileContent) {
      logger.warn('Workbook recalculation produced no workbook', { error: result.error })
      return buffer
    }
    const recalculated = Buffer.from(result.exportedFileContent, 'base64')
    await openWorkbook(recalculated)
    signal?.throwIfAborted()
    return recalculated
  } catch (error) {
    if (signal?.aborted) throw error
    logger.warn('Workbook recalculation failed', { error: toError(error).message })
    return buffer
  }
}
