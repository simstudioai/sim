import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import type {
  ExpensifyCreateExpensesParams,
  ExpensifyCreateExpensesResponse,
} from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyObjectArray,
  expensifyRecords,
  expensifyRequest,
  expensifyText,
  readExpensifyReply,
} from '@/tools/expensify/utils'
import type { ToolConfig } from '@/tools/types'

/** https://integrations.expensify.com/Integration-Server/doc/#expense-creator */
export const expensifyCreateExpensesTool: ToolConfig<
  ExpensifyCreateExpensesParams,
  ExpensifyCreateExpensesResponse
> = {
  id: 'expensify_create_expenses',
  name: 'Expensify Create Expenses',
  description:
    'Create one or more expenses in an Expensify account, optionally on a report and with a category, tag, and tax rate. Creating expenses in another user’s account needs advanced permissions from Expensify.',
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
      description: 'Email of the Expensify account to create the expenses in',
    },
    expenses: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON array of expenses. Each needs merchant, created (yyyy-mm-dd), amount (whole cents, such as 1234 for 12.34), and currency (three-letter code), and may set externalID, category, tag, billable, reimbursable, comment, reportID, policyID, and tax ({ rateID, amount })',
    },
  },
  request: expensifyRequest((params) => ({
    job: {
      type: 'create',
      inputSettings: {
        type: 'expenses',
        employeeEmail: expensifyText(params.employeeEmail, 'Employee email'),
        transactionList: expensifyObjectArray(params.expenses, 'Expenses', { required: true }),
      },
    },
  })),
  transformResponse: async (response) => {
    const reply = await readExpensifyReply(response)
    return {
      success: true,
      output: {
        transactions: expensifyRecords(reply.transactionList).map((transaction) => ({
          transactionId: toStringOrNull(transaction.transactionID),
          amount: toNumberOrNull(transaction.amount),
          currency: toStringOrNull(transaction.currency),
          merchant: toStringOrNull(transaction.merchant),
          created: toStringOrNull(transaction.created),
        })),
      },
    }
  },
  outputs: {
    transactions: {
      type: 'array',
      description: 'The expenses created',
      items: {
        type: 'object',
        properties: {
          transactionId: { type: 'string', description: 'Expense ID', nullable: true },
          amount: { type: 'number', description: 'Amount in cents', nullable: true },
          currency: { type: 'string', description: 'Three-letter currency code', nullable: true },
          merchant: { type: 'string', description: 'Merchant name', nullable: true },
          created: { type: 'string', description: 'Expense date (yyyy-mm-dd)', nullable: true },
        },
      },
    },
  },
}
