import { z } from 'zod'

/** Every `format` the exportToFile API accepts; PNG is Power BI reports only, the last six paginated only. */
const POWERBI_EXPORT_FORMATS = [
  'PDF',
  'PPTX',
  'PNG',
  'XLSX',
  'DOCX',
  'CSV',
  'XML',
  'MHTML',
  'IMAGE',
  'ACCESSIBLEPDF',
] as const

/** Formats only paginated reports export, which take no Power BI report configuration. */
const PAGINATED_ONLY_FORMATS = new Set([
  'XLSX',
  'DOCX',
  'CSV',
  'XML',
  'MHTML',
  'IMAGE',
  'ACCESSIBLEPDF',
])

export const POWERBI_EXPORT_DEFAULT_TIMEOUT_SECONDS = 600
/**
 * Microsoft documents a 60-minute cap for paginated exports. The ceiling stays under Copilot's
 * hour-long tool watchdog so this timeout, not the watchdog, ends a slow export.
 */
const POWERBI_EXPORT_MAX_TIMEOUT_SECONDS = 3300

const optionalText = z.string().trim().optional().nullable()

export const powerBIExportReportInputSchema = z
  .object({
    accessToken: z.string().min(1, 'Access token is required'),
    groupId: z.string().trim().min(1, 'Workspace ID is required'),
    reportId: z.string().trim().min(1, 'Report ID is required'),
    format: z.preprocess(
      (value) => (typeof value === 'string' ? value.trim().toUpperCase() : value),
      z.enum(POWERBI_EXPORT_FORMATS, {
        error: `Format must be one of ${POWERBI_EXPORT_FORMATS.join(', ')}`,
      })
    ),
    pageNames: z.array(z.string().trim().min(1)).optional().nullable(),
    reportLevelFilter: optionalText,
    locale: optionalText,
    includeHiddenPages: z.boolean().optional().nullable(),
    fileName: optionalText,
    timeoutSeconds: z
      .number()
      .int('Timeout must be a whole number of seconds')
      .min(30, 'Timeout must be at least 30 seconds')
      .max(
        POWERBI_EXPORT_MAX_TIMEOUT_SECONDS,
        `Timeout must be at most ${POWERBI_EXPORT_MAX_TIMEOUT_SECONDS} seconds`
      )
      .optional()
      .nullable(),
  })
  .refine(
    (input) =>
      !PAGINATED_ONLY_FORMATS.has(input.format) ||
      (!input.pageNames?.length &&
        !input.reportLevelFilter &&
        !input.locale &&
        input.includeHiddenPages !== true),
    {
      message:
        'Pages, report filter, locale, and hidden pages apply only to Power BI reports; paginated-report formats (XLSX, DOCX, CSV, XML, MHTML, IMAGE, ACCESSIBLEPDF) do not accept them',
    }
  )

export type PowerBIExportReportInput = z.infer<typeof powerBIExportReportInputSchema>
