import { toStringOrNull } from '@sim/utils/coerce'
import type {
  ExpensifyMarkReportsReimbursedParams,
  ExpensifyMarkReportsReimbursedResponse,
} from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyDate,
  expensifyIdList,
  expensifyRecords,
  expensifyRequest,
  optionalExpensifyText,
  readExpensifyReply,
} from '@/tools/expensify/utils'
import type { ToolConfig } from '@/tools/types'

const REPORT_PROBLEM_PROPERTIES = {
  reportId: { type: 'string', description: 'Report ID', nullable: true },
  reason: { type: 'string', description: 'Why the report was not updated', nullable: true },
} as const

function reportProblems(value: unknown) {
  return expensifyRecords(value).map((report) => ({
    reportId: toStringOrNull(report.reportID),
    reason: toStringOrNull(report.reason),
  }))
}

/** https://integrations.expensify.com/Integration-Server/doc/#report-status-updater */
export const expensifyMarkReportsReimbursedTool: ToolConfig<
  ExpensifyMarkReportsReimbursedParams,
  ExpensifyMarkReportsReimbursedResponse
> = {
  id: 'expensify_mark_reports_reimbursed',
  name: 'Expensify Mark Reports Reimbursed',
  description:
    'Mark approved Expensify reports as reimbursed, by report ID or by date range. Reports in any other status are skipped and listed.',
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
      description: 'Comma-separated report IDs to mark. Required unless a start date is given',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Mark reports submitted or created on or after this date (yyyy-mm-dd). Required unless report IDs are given',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Mark reports submitted or created on or before this date (yyyy-mm-dd)',
    },
    paymentSource: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Where the payment was made, such as ADP (1 to 100 characters)',
    },
  },
  request: expensifyRequest((params) => {
    const reportIDList = expensifyIdList(params.reportIds)
    const startDate = expensifyDate(params.startDate, 'Start date')
    const endDate = expensifyDate(params.endDate, 'End date')
    if (!reportIDList && !startDate) throw new Error('Give report IDs or a start date')
    const paymentSource = optionalExpensifyText(params.paymentSource)
    if (paymentSource && paymentSource.length > 100) {
      throw new Error('Payment source must be at most 100 characters')
    }
    return {
      job: {
        type: 'update',
        inputSettings: {
          type: 'reportStatus',
          status: 'REIMBURSED',
          paymentSource,
          filters: {
            reportIDList,
            startDate,
            endDate,
          },
        },
      },
    }
  }),
  transformResponse: async (response) => {
    const reply = await readExpensifyReply(response, [200, 207])
    return {
      success: true,
      output: {
        reportIds: Array.isArray(reply.reportIDs)
          ? reply.reportIDs.filter((id): id is string => typeof id === 'string')
          : [],
        skippedReports: reportProblems(reply.skippedReports),
        failedReports: reportProblems(reply.failedReports),
      },
    }
  },
  outputs: {
    reportIds: {
      type: 'array',
      description: 'IDs of the reports marked as reimbursed',
      items: { type: 'string' },
    },
    skippedReports: {
      type: 'array',
      description: 'Reports skipped because of their status; empty when none were',
      items: { type: 'object', properties: REPORT_PROBLEM_PROPERTIES },
    },
    failedReports: {
      type: 'array',
      description: 'Reports that failed to update for another reason; empty when none did',
      items: { type: 'object', properties: REPORT_PROBLEM_PROPERTIES },
    },
  },
}
