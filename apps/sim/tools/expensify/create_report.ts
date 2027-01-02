import { toStringOrNull } from '@sim/utils/coerce'
import type {
  ExpensifyCreateReportParams,
  ExpensifyCreateReportResponse,
} from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyObjectArray,
  expensifyRequest,
  expensifyText,
  readExpensifyReply,
} from '@/tools/expensify/utils'
import { readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

/** https://integrations.expensify.com/Integration-Server/doc/#report-creator */
export const expensifyCreateReportTool: ToolConfig<
  ExpensifyCreateReportParams,
  ExpensifyCreateReportResponse
> = {
  id: 'expensify_create_report',
  name: 'Expensify Create Report',
  description:
    'Create an expense report with its expenses in a user’s Expensify account. Expensify must first enable this for your domain (ask concierge@expensify.com), and the account must be a domain and policy admin.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: EXPENSIFY_ERROR_EXTRACTOR,
  oauth: EXPENSIFY_OAUTH,
  params: {
    ...EXPENSIFY_AUTH_PARAMS,
    employeeEmail: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Email of the Expensify account to create the report in',
    },
    policyId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the policy to create the report in',
    },
    title: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Report title',
    },
    reportFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON object of the policy’s report field values, keyed by field name with every non-alphanumeric character replaced by an underscore, such as { "reason_of_trip": "Business trip" }',
    },
    expenses: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON array of expenses for the report. Each needs date (yyyy-mm-dd), currency (three-letter code), merchant, and amount (whole cents, such as 1234 for 12.34)',
    },
  },
  request: expensifyRequest((params) => {
    const fields = readJsonObject(params.reportFields, 'Report fields must be a JSON object')
    return {
      job: {
        type: 'create',
        inputSettings: {
          type: 'report',
          policyID: expensifyText(params.policyId, 'Policy ID'),
          report: {
            title: expensifyText(params.title, 'Title'),
            fields,
          },
          employeeEmail: expensifyText(params.employeeEmail, 'Employee email'),
          expenses: expensifyObjectArray(params.expenses, 'Expenses', { required: true }),
        },
      },
    }
  }),
  transformResponse: async (response) => {
    const reply = await readExpensifyReply(response)
    const reportId = toStringOrNull(reply.reportID)
    if (!reportId) throw new Error('Expensify returned an unexpected response')
    return {
      success: true,
      output: { reportId, reportName: toStringOrNull(reply.reportName) },
    }
  },
  outputs: {
    reportId: { type: 'string', description: 'ID of the new report' },
    reportName: { type: 'string', description: 'Name of the new report', nullable: true },
  },
}
