import { toBooleanFromInput } from '@sim/utils/coerce'
import {
  EXPENSIFY_REPORT_CSV_TEMPLATE,
  EXPENSIFY_REPORT_JSON_TEMPLATE,
} from '@/tools/expensify/templates'
import type { ExpensifyExportReportsParams, ExpensifyExportResponse } from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyDate,
  expensifyEmailAction,
  expensifyIdList,
  expensifyRequest,
  expensifyTemplate,
  optionalExpensifyText,
  readExpensifyFileName,
} from '@/tools/expensify/utils'
import { splitList } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

const REPORT_STATES = new Set(['OPEN', 'SUBMITTED', 'APPROVED', 'REIMBURSED', 'ARCHIVED'])

/**
 * The formats Sim exports to, with the template used when none is given. PDF is left out: the
 * exporter makes one PDF per report, and how it names several files in its answer is not
 * documented.
 */
const FILE_FORMATS: Record<string, string | undefined> = {
  csv: EXPENSIFY_REPORT_CSV_TEMPLATE,
  txt: EXPENSIFY_REPORT_CSV_TEMPLATE,
  xls: EXPENSIFY_REPORT_CSV_TEMPLATE,
  xlsx: EXPENSIFY_REPORT_CSV_TEMPLATE,
  json: EXPENSIFY_REPORT_JSON_TEMPLATE,
  xml: undefined,
}

function fileExtension(value: unknown): string {
  const extension = optionalExpensifyText(value)?.toLowerCase() ?? 'csv'
  if (!Object.hasOwn(FILE_FORMATS, extension)) {
    throw new Error(`File format must be one of ${Object.keys(FILE_FORMATS).join(', ')}`)
  }
  return extension
}

function reportStates(value: unknown): string | undefined {
  const states = splitList(value).map((state) => state.toUpperCase())
  const unknown = states.filter((state) => !REPORT_STATES.has(state))
  if (unknown.length > 0) {
    throw new Error(`Report states must be any of ${[...REPORT_STATES].join(', ')}`)
  }
  return states.length > 0 ? states.join(',') : undefined
}

function reportLimit(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const limit = Number(value)
  if (!Number.isInteger(limit) || limit < 1)
    throw new Error('Limit must be a positive whole number')
  return String(limit)
}

/** https://integrations.expensify.com/Integration-Server/doc/#report-exporter */
export const expensifyExportReportsTool: ToolConfig<
  ExpensifyExportReportsParams,
  ExpensifyExportResponse
> = {
  id: 'expensify_export_reports',
  name: 'Expensify Export Reports',
  description:
    'Export Expensify reports and their expenses to a CSV, Excel, text, JSON, or XML file, chosen by report ID or by date range, and get the file name to download. Can also mark the reports as exported or email a link to the file.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: EXPENSIFY_ERROR_EXTRACTOR,
  oauth: EXPENSIFY_OAUTH,
  params: {
    ...EXPENSIFY_AUTH_PARAMS,
    reportIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated report IDs to export. Required unless a start date or approved-after date is given',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Export reports submitted or created on or after this date (yyyy-mm-dd). Required unless report IDs or an approved-after date are given',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Export reports submitted or created on or before this date (yyyy-mm-dd). Required when the start or approved-after date is over a year ago; the range cannot exceed one year',
    },
    approvedAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Export only reports approved on or after this date (yyyy-mm-dd)',
    },
    policyIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated policy IDs the reports must belong to',
    },
    reportStates: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated report states to export: OPEN, SUBMITTED, APPROVED, REIMBURSED, ARCHIVED',
    },
    markedAsExported: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Skip reports already marked as exported with this label',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Most reports to export',
    },
    employeeEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Export the reports of this account instead; restricted to certain domains, and Open reports are then left out',
    },
    fileExtension: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'File format: csv (default), xls, xlsx, txt, json, or xml',
    },
    fileBasename: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Start of the file name; Expensify adds a random part to keep it unique. Defaults to export',
    },
    template: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'FreeMarker template that formats the file. Defaults to one row per expense (report, submitter, date, merchant, amount, currency, category, tag, comment) for every format but xml, which needs a template',
    },
    markAsExportedLabel: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'After the export, mark the reports as exported with this label',
    },
    emailRecipients: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated emails to send a link to the file to',
    },
    emailMessage: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Message of the email sent to the recipients: plain text or FreeMarker, where the filenames list names the generated files',
    },
    test: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Make the file without marking the reports or sending the email',
    },
  },
  request: expensifyRequest((params) => {
    const reportIDList = expensifyIdList(params.reportIds)
    const startDate = expensifyDate(params.startDate, 'Start date')
    const approvedAfter = expensifyDate(params.approvedAfter, 'Approved after')
    if (!reportIDList && !startDate && !approvedAfter) {
      throw new Error('Give report IDs, a start date, or an approved-after date')
    }
    const endDate = expensifyDate(params.endDate, 'End date')
    const policyIDList = expensifyIdList(params.policyIds)
    const markedAsExported = optionalExpensifyText(params.markedAsExported)
    const reportState = reportStates(params.reportStates)
    const limit = reportLimit(params.limit)
    const employeeEmail = optionalExpensifyText(params.employeeEmail)
    const extension = fileExtension(params.fileExtension)
    const fileBasename = optionalExpensifyText(params.fileBasename)
    const label = optionalExpensifyText(params.markAsExportedLabel)
    const email = expensifyEmailAction(params.emailRecipients, params.emailMessage)
    const onFinish = [
      ...(label ? [{ actionName: 'markAsExported', label }] : []),
      ...(email ? [email] : []),
    ]
    const test = toBooleanFromInput(params.test)
    return {
      job: {
        type: 'file',
        ...(test === undefined ? {} : { test: String(test) }),
        onReceive: { immediateResponse: ['returnRandomFileName'] },
        inputSettings: {
          type: 'combinedReportData',
          reportState,
          limit,
          employeeEmail,
          filters: {
            reportIDList,
            policyIDList,
            startDate,
            endDate,
            approvedAfter,
            markedAsExported,
          },
        },
        outputSettings: {
          fileExtension: extension,
          fileBasename,
        },
        ...(onFinish.length > 0 ? { onFinish } : {}),
      },
      fields: { template: expensifyTemplate(params.template, FILE_FORMATS[extension]) },
    }
  }),
  transformResponse: async (response) => ({
    success: true,
    output: { fileName: await readExpensifyFileName(response) },
  }),
  outputs: {
    fileName: {
      type: 'string',
      description: 'Name of the generated file; pass it to Download Export File',
    },
  },
}
