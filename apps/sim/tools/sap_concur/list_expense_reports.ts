import type { ListExpenseReportsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig, OutputProperty } from '@/tools/types'

const dateFilterDescription = (field: string, direction: 'before' | 'after') =>
  `Return reports whose ${field} is ${direction} this date (yyyy-MM-dd or yyyy-MM-ddTHH:mm:ss.SSS)`

const reportItemProperties: Record<string, OutputProperty> = {
  ID: { type: 'string', description: 'Report ID', optional: true },
  URI: { type: 'string', description: 'Self URI', optional: true },
  Name: { type: 'string', description: 'Report name', optional: true },
  Total: { type: 'number', description: 'Report total', optional: true },
  CurrencyCode: { type: 'string', description: 'ISO 4217 currency code', optional: true },
  Country: { type: 'string', description: 'Report country (ISO 3166-1 alpha-2)', optional: true },
  CountrySubdivision: {
    type: 'string',
    description: 'Report country subdivision (ISO 3166-2)',
    optional: true,
  },
  CreateDate: { type: 'string', description: 'Creation date', optional: true },
  SubmitDate: { type: 'string', description: 'Submit date', optional: true },
  ProcessingPaymentDate: {
    type: 'string',
    description: 'Date the report completed all approvals and was ready for payment',
    optional: true,
  },
  PaidDate: { type: 'string', description: 'Paid date', optional: true },
  UserDefinedDate: {
    type: 'string',
    description: 'Report date assigned by the user',
    optional: true,
  },
  LastModifiedDate: { type: 'string', description: 'Last modified date', optional: true },
  ReceiptsReceived: {
    type: 'boolean',
    description: 'Whether the report was marked as receipts confirmed by the processor',
    optional: true,
  },
  LastComment: { type: 'string', description: 'Most recent comment text', optional: true },
  OwnerLoginID: { type: 'string', description: 'Owner login ID', optional: true },
  OwnerName: { type: 'string', description: 'Owner display name', optional: true },
  ApproverLoginID: { type: 'string', description: 'Approver login ID', optional: true },
  ApproverName: { type: 'string', description: 'Approver display name', optional: true },
  ApprovalStatusName: { type: 'string', description: 'Approval status name', optional: true },
  ApprovalStatusCode: { type: 'string', description: 'Approval status code', optional: true },
  PaymentStatusName: { type: 'string', description: 'Payment status name', optional: true },
  PaymentStatusCode: { type: 'string', description: 'Payment status code', optional: true },
  PersonalAmount: {
    type: 'number',
    description: 'Total of expenses marked as personal',
    optional: true,
  },
  AmountDueEmployee: { type: 'number', description: 'Amount due employee', optional: true },
  AmountDueCompanyCard: {
    type: 'number',
    description: 'Amount due the company card',
    optional: true,
  },
  TotalClaimedAmount: { type: 'number', description: 'Total claimed amount', optional: true },
  TotalApprovedAmount: { type: 'number', description: 'Total approved amount', optional: true },
  LedgerName: { type: 'string', description: 'Expense report ledger name', optional: true },
  PolicyID: { type: 'string', description: 'Expense policy ID', optional: true },
  EverSentBack: {
    type: 'boolean',
    description: 'Whether the report has ever been sent back',
    optional: true,
  },
  HasException: {
    type: 'boolean',
    description: 'Whether the report has any exception',
    optional: true,
  },
  WorkflowActionUrl: {
    type: 'string',
    description: 'URL for posting a workflow action to the report',
    optional: true,
  },
}

export const listExpenseReportsTool: InternalToolConfig<
  ListExpenseReportsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_expense_reports',
  name: 'SAP Concur List Expense Reports',
  description:
    'List expense reports (GET /api/v3.0/expense/reports). Returns a v3 envelope with Items and NextPage. Does not return Central Reconciliation reports.',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    user: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Login ID of the report owner, or ALL for every owner. Omit for the token owner. Requires the Web Services Admin role.',
    },
    approvalStatusCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Approval status code, or a comma-separated list (e.g. A_PEND,A_ACCO). Standard codes: A_AAFH, A_ACCO, A_APPR, A_EXTV, A_FILE, A_NOTF, A_PBDG, A_PECO, A_PEND, A_PVAL, A_RESU, A_RHLD, A_TEXP',
    },
    paymentStatusCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Payment status code, or a comma-separated list (e.g. P_NOTP,P_PROC). Standard codes: P_HOLD, P_NOTP, P_PAID, P_PAYC, P_PROC',
    },
    currencyCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Report currency as a 3-letter ISO 4217 code (e.g. USD)',
    },
    paymentType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Payment type ID used by at least one expense in the report (PaymentTypeID from Expense Group Configurations v3)',
    },
    reimbursementMethod: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Reimbursement method: ADPPAYR (ADP Payroll), APCHECK (AP company check), CNQRPAY (Expense Pay), or PMTSERV (other payment service)',
    },
    approverLoginID: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Login ID of the current approver assigned to the report',
    },
    expenseTypeCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Expense type code used by at least one expense in the report',
    },
    attendeeTypeCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return reports with expenses that have attendees of this type',
    },
    countryCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Report country as an ISO 3166-1 alpha-2 code (e.g. US)',
    },
    batchID: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Payment batch ID containing at least one payee of the report',
    },
    vendorName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Vendor description of at least one expense in the report',
    },
    hasVAT: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the report has at least one expense with VAT details',
    },
    hasImages: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the report has a report image or at least one expense image',
    },
    hasAttendees: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the report has at least one expense with an attendee',
    },
    hasBillableExpenses: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the report has at least one billable expense',
    },
    isTestUser: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the report owner is a test user',
    },
    expenseGroupConfigID: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Expense group configuration ID of the report's expense group",
    },
    entryTransactionDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Return reports with at least one expense whose transaction date is before this date (yyyy-MM-dd or yyyy-MM-ddTHH:mm:ss.SSS)',
    },
    entryTransactionDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Return reports with at least one expense whose transaction date is after this date (yyyy-MM-dd or yyyy-MM-ddTHH:mm:ss.SSS)',
    },
    createDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('create date', 'before'),
    },
    createDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('create date', 'after'),
    },
    userDefinedDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('user-defined report date', 'before'),
    },
    userDefinedDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('user-defined report date', 'after'),
    },
    submitDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('submit date', 'before'),
    },
    submitDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('submit date', 'after'),
    },
    processingPaymentDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('processing payment date', 'before'),
    },
    processingPaymentDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('processing payment date', 'after'),
    },
    paidDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('paid date', 'before'),
    },
    paidDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('paid date', 'after'),
    },
    modifiedDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('last modified date', 'before'),
    },
    modifiedDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: dateFilterDescription('last modified date', 'after'),
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of records per page (default 25)',
    },
    offset: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Starting page offset. The previous response returns NextPage as a full URI; pass its `offset` query parameter value here, not the whole URI.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: '/api/v3.0/expense/reports',
      method: 'GET',
      query: buildListQuery({
        user: params.user,
        approvalStatusCode: params.approvalStatusCode,
        paymentStatusCode: params.paymentStatusCode,
        currencyCode: params.currencyCode,
        paymentType: params.paymentType,
        reimbursementMethod: params.reimbursementMethod,
        approverLoginID: params.approverLoginID,
        expenseTypeCode: params.expenseTypeCode,
        attendeeTypeCode: params.attendeeTypeCode,
        countryCode: params.countryCode,
        batchID: params.batchID,
        vendorName: params.vendorName,
        hasVAT: params.hasVAT,
        hasImages: params.hasImages,
        hasAttendees: params.hasAttendees,
        hasBillableExpenses: params.hasBillableExpenses,
        isTestUser: params.isTestUser,
        expenseGroupConfigID: params.expenseGroupConfigID,
        entryTransactionDateBefore: params.entryTransactionDateBefore,
        entryTransactionDateAfter: params.entryTransactionDateAfter,
        createDateBefore: params.createDateBefore,
        createDateAfter: params.createDateAfter,
        userDefinedDateBefore: params.userDefinedDateBefore,
        userDefinedDateAfter: params.userDefinedDateAfter,
        submitDateBefore: params.submitDateBefore,
        submitDateAfter: params.submitDateAfter,
        processingPaymentDateBefore: params.processingPaymentDateBefore,
        processingPaymentDateAfter: params.processingPaymentDateAfter,
        paidDateBefore: params.paidDateBefore,
        paidDateAfter: params.paidDateAfter,
        modifiedDateBefore: params.modifiedDateBefore,
        modifiedDateAfter: params.modifiedDateAfter,
        limit: params.limit,
        offset: params.offset,
      }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Concur v3 expense reports envelope',
      properties: {
        Items: {
          type: 'array',
          description:
            'Report headers. Each item also carries Custom1-Custom20 and OrgUnit1-OrgUnit6 custom field objects { Type, Value, Code, ListItemID }, null unless configured on the report form',
          optional: true,
          items: { type: 'json', properties: reportItemProperties },
        },
        NextPage: {
          type: 'string',
          description:
            'Full URI of the next page; read its `offset` query parameter to page forward',
          optional: true,
        },
      },
    },
  },
}
