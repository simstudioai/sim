import type { GetExpenseFormFieldsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurFormFieldsResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getExpenseFormFieldsTool: InternalToolConfig<
  GetExpenseFormFieldsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_get_expense_form_fields',
  name: 'SAP Concur Get Expense Form Fields',
  description:
    'Get the configured form fields for an expense on a report (GET /expensereports/v4/reports/{reportId}/expenses/{expenseId}/formFields): labels, control and data types, access, required flags, list ids. Use it to see which fields an expense type expects before updating.',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    reportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense report ID',
    },
    expenseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense ID',
    },
    expenseTypeId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Expense type ID (e.g. BUSML) to return the form for a different expense type',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/expenses/${safeUrlPathSegment(params.expenseId, 'expenseId')}/formFields`,
      method: 'GET',
      query: buildListQuery({ expenseTypeId: params.expenseTypeId }),
    }),
  },
  transformResponse: transformSapConcurFormFieldsResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Form fields configured on the expense form',
      items: {
        type: 'json',
        properties: {
          formFieldId: { type: 'string', description: 'Form field identifier', optional: true },
          fieldId: { type: 'string', description: 'Field id (e.g. ExpName, Custom29)' },
          fieldName: { type: 'string', description: 'Field label', optional: true },
          controlType: { type: 'string', description: 'Control type (e.g. Edit)' },
          dataType: { type: 'string', description: 'Data type (e.g. String, Date)' },
          fieldAccess: {
            type: 'string',
            description: 'Access for the user: HD (hidden), RO (read-only), RW (read-write)',
          },
          isRequired: {
            type: 'boolean',
            description: 'Whether a value is required',
            optional: true,
          },
          requiredForAutoSave: {
            type: 'boolean',
            description: 'Whether the field must be set for a save even when others are missing',
          },
          isExternalList: {
            type: 'boolean',
            description: 'Whether the field uses an external (fetch list connector) list',
          },
          defaultValue: { type: 'json', description: 'Default value', optional: true },
          fieldSequence: { type: 'number', description: 'Position on the form', optional: true },
          maximumLength: { type: 'number', description: 'Maximum length', optional: true },
          listId: { type: 'string', description: 'Source list ID', optional: true },
          listLevel: {
            type: 'number',
            description: 'Level of this field in a connected list',
            optional: true,
          },
          parentFieldId: {
            type: 'string',
            description: 'Previous connected-list segment field',
            optional: true,
          },
          hasLineSeparator: {
            type: 'boolean',
            description: 'Whether the field has a line separator',
            optional: true,
          },
          isCopyDownSource: {
            type: 'boolean',
            description: 'Whether the field is a copy-down source',
            optional: true,
          },
          itemizationCopyDownAction: {
            type: 'string',
            description: 'Itemization copy-down action (ConfiguredCopyDown, None, ParentExpense)',
            optional: true,
          },
          tooltip: { type: 'string', description: 'Tooltip', optional: true },
          validationExpression: {
            type: 'string',
            description: 'Validation regular expression',
            optional: true,
          },
          validationMessage: {
            type: 'string',
            description: 'Validation failure message',
            optional: true,
          },
          referenceLink: { type: 'string', description: 'Related HATEOAS link', optional: true },
          targetFieldSettings: {
            type: 'array',
            description:
              'Settings for dependent fields (action, operator, value, searchBy, formFieldId)',
            optional: true,
            items: { type: 'json' },
          },
        },
      },
    },
  },
}
