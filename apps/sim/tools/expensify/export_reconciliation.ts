import { toStringOrNull } from '@sim/utils/coerce'
import {
  EXPENSIFY_RECONCILIATION_CSV_TEMPLATE,
  EXPENSIFY_RECONCILIATION_JSON_TEMPLATE,
} from '@/tools/expensify/templates'
import type {
  ExpensifyExportReconciliationParams,
  ExpensifyExportResponse,
} from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyDate,
  expensifyEmailAction,
  expensifyRequest,
  expensifyTemplate,
  expensifyText,
  optionalExpensifyText,
  readExpensifyReply,
} from '@/tools/expensify/utils'
import type { ToolConfig } from '@/tools/types'

/** The formats the reconciliation job takes, with the template used when none is given. */
const FILE_FORMATS: Record<string, string | undefined> = {
  csv: EXPENSIFY_RECONCILIATION_CSV_TEMPLATE,
  txt: EXPENSIFY_RECONCILIATION_CSV_TEMPLATE,
  json: EXPENSIFY_RECONCILIATION_JSON_TEMPLATE,
  xml: undefined,
}

const CARD_SCOPES: Record<string, string> = { unreported: 'Unreported', all: 'All' }

function requiredDate(value: unknown, label: string): string {
  const date = expensifyDate(value, label)
  if (!date) throw new Error(`${label} is required`)
  return date
}

/** https://integrations.expensify.com/Integration-Server/doc/#reconciliation */
export const expensifyExportReconciliationTool: ToolConfig<
  ExpensifyExportReconciliationParams,
  ExpensifyExportResponse
> = {
  id: 'expensify_export_reconciliation',
  name: 'Expensify Export Card Reconciliation',
  description:
    'Export a domain’s company card transactions for a date range to a CSV, text, JSON, or XML file, all of them or only unreported ones, and get the file name to download. Needs credentials of a domain admin.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: EXPENSIFY_ERROR_EXTRACTOR,
  oauth: EXPENSIFY_OAUTH,
  params: {
    ...EXPENSIFY_AUTH_PARAMS,
    domain: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Domain to reconcile, such as example.com',
    },
    startDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'First day of card transactions to include (yyyy-mm-dd)',
    },
    endDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Last day of card transactions to include (yyyy-mm-dd)',
    },
    cardScope: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Which card transactions to include: unreported or all',
    },
    feed: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Card feed to include; defaults to all feeds (export_all_feeds)',
    },
    fileExtension: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'File format: csv (default), txt, json, or xml',
    },
    template: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'FreeMarker reconciliation template that formats the file. Defaults to Expensify’s own reconciliation template for csv and txt, and a JSON version of it for json; xml needs a template',
    },
    emailRecipients: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated emails to send a link to the file to',
    },
  },
  request: expensifyRequest((params) => {
    const extension = optionalExpensifyText(params.fileExtension)?.toLowerCase() ?? 'csv'
    if (!Object.hasOwn(FILE_FORMATS, extension)) {
      throw new Error(`File format must be one of ${Object.keys(FILE_FORMATS).join(', ')}`)
    }
    const scope = CARD_SCOPES[expensifyText(params.cardScope, 'Card scope').toLowerCase()]
    if (!scope) throw new Error('Card scope must be unreported or all')
    const email = expensifyEmailAction(params.emailRecipients)
    return {
      job: {
        type: 'reconciliation',
        inputSettings: {
          startDate: requiredDate(params.startDate, 'Start date'),
          endDate: requiredDate(params.endDate, 'End date'),
          domain: expensifyText(params.domain, 'Domain'),
          feed: optionalExpensifyText(params.feed) ?? 'export_all_feeds',
          type: scope,
          async: false,
        },
        outputSettings: { fileExtension: extension },
        ...(email ? { onFinish: [email] } : {}),
      },
      fields: { template: expensifyTemplate(params.template, FILE_FORMATS[extension]) },
    }
  }),
  transformResponse: async (response) => {
    const reply = await readExpensifyReply(response)
    const fileName = toStringOrNull(reply.filename)
    if (!fileName) throw new Error('Expensify returned an unexpected response')
    return { success: true, output: { fileName } }
  },
  outputs: {
    fileName: {
      type: 'string',
      description:
        'Name of the generated file; pass it to Download Export File with the reconciliation file system',
    },
  },
}
