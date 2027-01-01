import type { GetReportFormFieldsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurFormFieldsResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getReportFormFieldsTool: InternalToolConfig<
  GetReportFormFieldsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_get_report_form_fields',
  name: 'SAP Concur Get Report Form Fields',
  description:
    'Get the configured header form fields of an expense report (GET /expensereports/v4/reports/{reportId}/formFields): labels, data and control types, access, and required flags.',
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
    policyId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Policy ID to evaluate the form against',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/formFields`,
      method: 'GET',
      query: buildListQuery({ policyId: params.policyId }),
    }),
  },
  transformResponse: transformSapConcurFormFieldsResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Configured report form fields',
      items: {
        type: 'json',
        properties: {
          fieldId: { type: 'string', description: 'Field ID (e.g. Name, custom1)' },
          formFieldId: { type: 'string', description: 'Form field ID', optional: true },
          fieldName: { type: 'string', description: 'Field label', optional: true },
          controlType: { type: 'string', description: 'Control type (e.g. Edit)' },
          dataType: { type: 'string', description: 'Data type (e.g. String, Date)' },
          fieldAccess: {
            type: 'string',
            description: "Caller's access: HD (hidden), RO (read-only), or RW (read-write)",
          },
          isRequired: {
            type: 'boolean',
            description: 'Whether a value is required',
            optional: true,
          },
          requiredForAutoSave: {
            type: 'boolean',
            description: 'Whether the field must be set to save the report',
          },
          fieldSequence: {
            type: 'number',
            description: 'Position of the field on the form',
            optional: true,
          },
          maximumLength: { type: 'number', description: 'Maximum length', optional: true },
          defaultValue: { type: 'json', description: 'Default value', optional: true },
          listId: { type: 'string', description: 'Source list ID', optional: true },
          listLevel: {
            type: 'number',
            description: 'Level of the field in a connected list',
            optional: true,
          },
          parentFieldId: {
            type: 'string',
            description: 'Form field of the previous connected-list level',
            optional: true,
          },
          isExternalList: {
            type: 'boolean',
            description: 'Whether the field uses an external (fetch) list',
          },
          isCopyDownSource: {
            type: 'boolean',
            description: 'Whether the field is a copy-down source for other fields',
            optional: true,
          },
          itemizationCopyDownAction: {
            type: 'string',
            description: 'Itemization copy-down action (e.g. ConfiguredCopyDown, None)',
            optional: true,
          },
          hasLineSeparator: {
            type: 'boolean',
            description: 'Whether the field has a line separator',
            optional: true,
          },
          tooltip: { type: 'string', description: 'Tooltip text', optional: true },
          validationExpression: {
            type: 'string',
            description: 'Validation regular expression',
            optional: true,
          },
          validationMessage: {
            type: 'string',
            description: 'Message shown when validation fails',
            optional: true,
          },
          referenceLink: { type: 'string', description: 'Related HATEOAS URL', optional: true },
          targetFieldSettings: {
            type: 'array',
            description: 'Settings for dependent or target fields',
            optional: true,
          },
        },
      },
    },
  },
}
