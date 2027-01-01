import { isRecordLike } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import type { SapConcurBaseParams, SapConcurResponse } from '@/tools/sap_concur/types'
import type { OutputProperty, ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const scimUserOutputProperties: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'User UUID' },
  externalId: {
    type: 'string',
    description: 'External identifier set by the provisioning client',
    optional: true,
  },
  userName: { type: 'string', description: 'Unique username (often email)' },
  displayName: { type: 'string', description: 'Display name', optional: true },
  nickName: { type: 'string', description: 'Casual or alternate name', optional: true },
  title: { type: 'string', description: 'Job title', optional: true },
  preferredLanguage: { type: 'string', description: 'Preferred language tag', optional: true },
  timezone: { type: 'string', description: 'Timezone (e.g., America/Los_Angeles)', optional: true },
  active: { type: 'boolean', description: 'Whether the user is active', optional: true },
  dateOfBirth: { type: 'string', description: 'Date of birth (YYYY-MM-DD)', optional: true },
  name: {
    type: 'json',
    description: 'Structured name',
    optional: true,
    properties: {
      formatted: { type: 'string', description: 'Formatted full name', optional: true },
      academicTitle: { type: 'string', description: 'Academic title', optional: true },
      familyName: { type: 'string', description: 'Family (last) name', optional: true },
      familyNamePrefix: { type: 'string', description: 'Family name prefix', optional: true },
      givenName: { type: 'string', description: 'Given (first) name', optional: true },
      legalName: { type: 'string', description: 'Legal name (read-only)', optional: true },
      middleName: { type: 'string', description: 'Middle name', optional: true },
      middleInitial: { type: 'string', description: 'Middle initial', optional: true },
      honorificPrefix: { type: 'string', description: 'Honorific prefix', optional: true },
      honorificSuffix: { type: 'string', description: 'Honorific suffix', optional: true },
    },
  },
  emails: {
    type: 'array',
    description: 'Email addresses',
    optional: true,
    items: {
      type: 'json',
      properties: {
        value: { type: 'string', description: 'Email address' },
        type: { type: 'string', description: 'Type (e.g., work, home)', optional: true },
        notifications: {
          type: 'boolean',
          description: 'Whether email notifications are enabled',
          optional: true,
        },
        verified: { type: 'boolean', description: 'Whether the email is verified', optional: true },
      },
    },
  },
  phoneNumbers: {
    type: 'array',
    description: 'Phone numbers',
    optional: true,
    items: {
      type: 'json',
      properties: {
        value: { type: 'string', description: 'Phone number' },
        type: { type: 'string', description: 'Type (work, mobile, fax, etc.)', optional: true },
        primary: { type: 'boolean', description: 'Primary phone flag', optional: true },
        display: { type: 'string', description: 'Display label', optional: true },
        notifications: {
          type: 'boolean',
          description: 'Whether SMS notifications are enabled',
          optional: true,
        },
      },
    },
  },
  addresses: {
    type: 'array',
    description: 'Addresses',
    optional: true,
    items: {
      type: 'json',
      properties: {
        type: { type: 'string', description: 'Address type (work, home, etc.)', optional: true },
        streetAddress: { type: 'string', description: 'Street address', optional: true },
        locality: { type: 'string', description: 'City / locality', optional: true },
        region: { type: 'string', description: 'State / region', optional: true },
        postalCode: { type: 'string', description: 'Postal code', optional: true },
        country: { type: 'string', description: 'ISO 3166-1 country code', optional: true },
      },
    },
  },
  entitlements: {
    type: 'array',
    description:
      'Concur products the user is entitled to. Supported values: Expense, Invoice, Request, Travel',
    optional: true,
    items: { type: 'string' },
  },
  schemas: {
    type: 'array',
    description: 'SCIM schemas the resource conforms to',
    optional: true,
    items: { type: 'string' },
  },
  meta: {
    type: 'json',
    description: 'Resource metadata',
    optional: true,
    properties: {
      created: { type: 'string', description: 'Creation timestamp', optional: true },
      lastModified: { type: 'string', description: 'Last modified timestamp', optional: true },
      resourceType: { type: 'string', description: 'Resource type (User)', optional: true },
      location: { type: 'string', description: 'Resource URL', optional: true },
      version: { type: 'number', description: 'Resource version number', optional: true },
    },
  },
  emergencyContacts: {
    type: 'array',
    description: 'Emergency contacts',
    optional: true,
    items: {
      type: 'json',
      properties: {
        name: { type: 'string', description: 'Contact full name', optional: true },
        relationship: { type: 'string', description: 'Relationship to user', optional: true },
        emails: { type: 'array', description: 'Emails', optional: true, items: { type: 'json' } },
        phones: { type: 'array', description: 'Phones', optional: true, items: { type: 'json' } },
        streetAddress: { type: 'string', description: 'Street address', optional: true },
        locality: { type: 'string', description: 'City / locality', optional: true },
        region: { type: 'string', description: 'State / region', optional: true },
        postalCode: { type: 'string', description: 'Postal code', optional: true },
        country: { type: 'string', description: 'ISO 3166-1 country code', optional: true },
      },
    },
  },
  localeOverrides: {
    type: 'json',
    description: 'Read-only locale and date/time/number preference overrides',
    optional: true,
    properties: {
      preference24Hour: { type: 'string', description: '24-hour clock preference', optional: true },
      preferenceCurrencySymbolLocation: {
        type: 'string',
        description: 'Position of the currency symbol',
        optional: true,
      },
      preferenceDateFormat: { type: 'string', description: 'Date format', optional: true },
      preferenceDefaultCalView: {
        type: 'string',
        description: 'Default calendar view',
        optional: true,
      },
      preferenceDistance: { type: 'string', description: 'Distance unit', optional: true },
      preferenceEndDayViewHour: {
        type: 'number',
        description: 'End hour of the day view (0-23)',
        optional: true,
      },
      preferenceFirstDayOfWeek: {
        type: 'string',
        description: 'First day of the week',
        optional: true,
      },
      preferenceHourMinuteSeparator: {
        type: 'string',
        description: 'Hour/minute separator character',
        optional: true,
      },
      preferenceNegativeCurrencyFormat: {
        type: 'string',
        description: 'Negative currency format',
        optional: true,
      },
      preferenceNegativeNumberFormat: {
        type: 'string',
        description: 'Negative number format',
        optional: true,
      },
      preferenceNumberFormat: { type: 'string', description: 'Number format', optional: true },
      preferenceStartDayViewHour: {
        type: 'number',
        description: 'Start hour of the day view (0-23)',
        optional: true,
      },
    },
  },
  'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': {
    type: 'json',
    description: 'SCIM Enterprise User extension',
    optional: true,
    properties: {
      employeeNumber: { type: 'string', description: 'Employee number', optional: true },
      companyId: { type: 'string', description: 'Concur company identifier', optional: true },
      startDate: { type: 'string', description: 'Employment start date', optional: true },
      terminationDate: {
        type: 'string',
        description: 'Employment termination date',
        optional: true,
      },
      leavesOfAbsence: {
        type: 'array',
        description: 'Leaves of absence',
        optional: true,
        items: {
          type: 'json',
          properties: {
            startDate: { type: 'string', description: 'Leave start date', optional: true },
            endDate: { type: 'string', description: 'Leave end date', optional: true },
            type: { type: 'string', description: 'Leave type', optional: true },
          },
        },
      },
      costCenter: { type: 'string', description: 'Cost center', optional: true },
      organization: { type: 'string', description: 'Organization', optional: true },
      division: { type: 'string', description: 'Division', optional: true },
      department: { type: 'string', description: 'Department', optional: true },
      manager: {
        type: 'json',
        description: 'Manager reference',
        optional: true,
        properties: {
          value: { type: 'string', description: 'Manager UUID', optional: true },
          $ref: { type: 'string', description: 'Manager resource URL', optional: true },
          displayName: { type: 'string', description: 'Manager display name', optional: true },
          employeeNumber: {
            type: 'string',
            description: 'Manager employee number',
            optional: true,
          },
        },
      },
    },
  },
  'urn:ietf:params:scim:schemas:extension:sap:2.0:User': {
    type: 'json',
    description: 'SAP SCIM extension',
    optional: true,
    properties: {
      userUuid: { type: 'string', description: 'SAP global user UUID', optional: true },
    },
  },
}

export const scimListResponseOutputProperties: Record<string, OutputProperty> = {
  schemas: {
    type: 'array',
    description: 'SCIM schemas the response conforms to',
    optional: true,
    items: { type: 'string' },
  },
  totalResults: {
    type: 'number',
    description: 'Total number of results matching the query',
    optional: true,
  },
  itemsPerPage: {
    type: 'number',
    description: 'Number of results returned in this page',
    optional: true,
  },
  startIndex: {
    type: 'number',
    description: '1-based index of the first result',
    optional: true,
  },
  nextCursor: {
    type: 'string',
    description:
      'SCIM v4.1 cursor to pass as the cursor query param to fetch the next page. Absent on the last page.',
    optional: true,
  },
  Resources: {
    type: 'array',
    description: 'SCIM User resources',
    optional: true,
    items: {
      type: 'json',
      properties: scimUserOutputProperties,
    },
  },
}

export const spendUserOutputProperties: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'User UUID' },
  schemas: {
    type: 'array',
    description: 'SCIM schemas and spend extensions present on the resource',
    optional: true,
    items: { type: 'string' },
  },
  meta: {
    type: 'json',
    description: 'Resource metadata',
    optional: true,
    properties: {
      resourceType: { type: 'string', description: 'Resource type (User)', optional: true },
      created: { type: 'string', description: 'Creation timestamp', optional: true },
      lastModified: { type: 'string', description: 'Last modified timestamp', optional: true },
      location: { type: 'string', description: 'Resource URL', optional: true },
      version: { type: 'number', description: 'Resource version', optional: true },
    },
  },
  'urn:ietf:params:scim:schemas:extension:spend:2.0:User': {
    type: 'json',
    description: 'Spend User extension',
    optional: true,
    properties: {
      reimbursementCurrency: {
        type: 'string',
        description: 'Reimbursement currency code',
        optional: true,
      },
      reimbursementType: {
        type: 'string',
        description: 'Reimbursement type: ACCOUNTS_PAYABLE, ADP_PAYROLL, CONCUR_PAY, or OTHER',
        optional: true,
      },
      ledgerCode: { type: 'string', description: 'Ledger code', optional: true },
      country: { type: 'string', description: 'ISO 3166 country code', optional: true },
      budgetCountryCode: {
        type: 'string',
        description: 'ISO 3166 country code for Budget',
        optional: true,
      },
      stateProvince: { type: 'string', description: 'State or province code', optional: true },
      locale: { type: 'string', description: 'Locale (e.g. en-US)', optional: true },
      cashAdvanceAccountCode: {
        type: 'string',
        description: 'Cash advance account code',
        optional: true,
      },
      testEmployee: { type: 'boolean', description: 'Whether this is a test user', optional: true },
      nonEmployee: {
        type: 'boolean',
        description: 'Whether the user is a non-employee',
        optional: true,
      },
      biManager: {
        type: 'json',
        description: 'Reporting manager reference (value, employeeNumber)',
        optional: true,
      },
      biHierarchy: {
        type: 'json',
        description: 'Last reporting hierarchy list item (code, syncGuid, href)',
        optional: true,
      },
      customData: {
        type: 'array',
        description: 'Custom fields as { id, value } (custom1-custom22, orgUnit1-orgUnit6)',
        optional: true,
        items: { type: 'json' },
      },
      officeLocationCountry: {
        type: 'string',
        description: 'Office location country code',
        optional: true,
      },
      officeLocationStateProvince: {
        type: 'string',
        description: 'Office location state or province code',
        optional: true,
      },
      officeLocationCity: { type: 'string', description: 'Office location city', optional: true },
    },
  },
  'urn:ietf:params:scim:schemas:extension:spend:2.0:Approver': {
    type: 'json',
    description:
      'Approvers by product (report, cashAdvance, request, invoice, purchaseRequest, statement, budget)',
    optional: true,
  },
  'urn:ietf:params:scim:schemas:extension:spend:2.0:ApproverLimit': {
    type: 'json',
    description:
      'Approver limits (costObjectApprover, authorizedApprover). Only the Global group is returned unless requested through attributes',
    optional: true,
  },
  'urn:ietf:params:scim:schemas:extension:spend:2.0:Delegate': {
    type: 'json',
    description: 'Delegates by product (expense, payment, purchaseRequest)',
    optional: true,
  },
  'urn:ietf:params:scim:schemas:extension:spend:2.0:Role': {
    type: 'json',
    description: 'Spend roles',
    optional: true,
    properties: {
      roles: {
        type: 'array',
        description: 'Assigned roles as { roleName, roleGroups }',
        optional: true,
        items: { type: 'json' },
      },
    },
  },
  'urn:ietf:params:scim:schemas:extension:spend:2.0:UserPreference': {
    type: 'json',
    description: 'Expense user preferences',
    optional: true,
  },
  'urn:ietf:params:scim:schemas:extension:spend:2.0:WorkflowPreference': {
    type: 'json',
    description: 'Workflow email and approver-prompt preferences',
    optional: true,
  },
  'urn:ietf:params:scim:schemas:extension:spend:2.0:InvoicePreference': {
    type: 'json',
    description: 'Invoice preferences',
    optional: true,
  },
  'urn:ietf:params:scim:schemas:extension:enterprise:2.0:Payroll': {
    type: 'json',
    description: 'Payroll (ADP) settings',
    optional: true,
  },
}

/** Datacenter and OAuth credentials every SAP Concur tool takes. */
export const SAP_CONCUR_AUTH_PARAMS = {
  datacenter: {
    type: 'string',
    required: false,
    visibility: 'user-only',
    description: 'Concur datacenter base URL (defaults to us.api.concursolutions.com)',
  },
  grantType: {
    type: 'string',
    required: false,
    visibility: 'user-only',
    description: 'OAuth grant type: client_credentials (default) or password',
  },
  clientId: {
    type: 'string',
    required: true,
    visibility: 'user-only',
    description: 'Concur OAuth client ID',
  },
  clientSecret: {
    type: 'string',
    required: true,
    visibility: 'user-only',
    description: 'Concur OAuth client secret',
  },
  username: {
    type: 'string',
    required: false,
    visibility: 'user-only',
    description: 'Username (only for password grant)',
  },
  password: {
    type: 'string',
    required: false,
    visibility: 'user-only',
    description: 'Password (only for password grant)',
  },
  companyUuid: {
    type: 'string',
    required: false,
    visibility: 'user-only',
    description: 'Company UUID for multi-company access tokens',
  },
} as const satisfies ToolConfig['params']

export function baseSapConcurInput(params: SapConcurBaseParams): Record<string, unknown> {
  const body: Record<string, unknown> = {
    datacenter: params.datacenter ?? 'us.api.concursolutions.com',
    grantType: params.grantType ?? 'client_credentials',
    clientId: params.clientId,
    clientSecret: params.clientSecret,
  }
  if (params.username) body.username = params.username
  if (params.password) body.password = params.password
  if (params.companyUuid) body.companyUuid = params.companyUuid
  return body
}

/**
 * Build a Concur query object from loosely typed tool params.
 *
 * Runs at execution time, after variable resolution, so it is the legal place to coerce
 * types. The agent/LLM tool-call path invokes tools directly and bypasses
 * `tools.config.params`, so a model emitting the string `'false'` would otherwise reach
 * Concur as the literal text `false`, which most filters read as truthy. Only a value that
 * is exactly `'true'` or `'false'` is converted — operator-prefixed filter strings such as
 * `eq:true` or `sw:foo` must pass through untouched. Non-finite numbers are dropped rather
 * than serialized as `NaN`, which the operation schema would reject as `null`.
 */
export function buildListQuery(
  params: Record<string, string | number | boolean | undefined | null>
): Record<string, string | number | boolean> {
  const query: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) continue
      query[key] = value
      continue
    }
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed === '') continue
      if (trimmed === 'true' || trimmed === 'false') {
        query[key] = trimmed === 'true'
        continue
      }
      query[key] = value
      continue
    }
    query[key] = value
  }
  return query
}

/**
 * Cap for a non-JSON operation body echoed back in the thrown error, enough to identify a
 * malformed response without pasting a whole document into the message.
 */
const OPERATION_NON_JSON_BODY_MAX_LENGTH = 200

/**
 * Normalize the direct operation's envelope into a tool response.
 *
 * The body is read as text and parsed explicitly so a malformed provider-operation response
 * produces an actionable error rather than an opaque `SyntaxError` from `response.json()`.
 */
export async function transformSapConcurResponse(response: Response): Promise<SapConcurResponse> {
  const text = await response.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(
      `Concur operation returned a non-JSON response (HTTP ${response.status}): ${truncate(
        text,
        OPERATION_NON_JSON_BODY_MAX_LENGTH
      )}`
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `Concur operation returned a non-JSON response (HTTP ${response.status}): ${truncate(
        text,
        OPERATION_NON_JSON_BODY_MAX_LENGTH
      )}`
    )
  }
  const data = parsed as
    | { success: true; output?: { status: number; data: unknown } }
    | { success: false; error?: string; status?: number }
  if (!('success' in data) || data.success === false) {
    const errMessage = 'error' in data && data.error ? data.error : 'Concur request failed'
    throw new Error(errMessage)
  }
  if (!data.output) {
    throw new Error('Concur operation returned no output')
  }
  return {
    success: true,
    output: {
      status: data.output.status,
      data: data.output.data,
    },
  }
}

/**
 * Like {@link transformSapConcurResponse}, for endpoints whose schema returns one object but
 * whose documented example wraps it in a one-element array (Travel Request v4 allocations and
 * request cash advance detail).
 * Unwrapping keeps `data.<field>` references stable whichever form Concur sends.
 */
export async function transformSapConcurSingleResourceResponse(
  response: Response
): Promise<SapConcurResponse> {
  const result = await transformSapConcurResponse(response)
  const { data } = result.output
  if (!Array.isArray(data) || data.length !== 1) return result
  return { ...result, output: { ...result.output, data: data[0] } }
}

/**
 * Like {@link transformSapConcurResponse}, for the Expense Report v4 form-field endpoints: the
 * schema names a `{ formFields: [...] }` wrapper while the documented example is a bare array.
 * Unwrapping keeps `data[i].<field>` references stable whichever form Concur sends.
 */
export async function transformSapConcurFormFieldsResponse(
  response: Response
): Promise<SapConcurResponse> {
  const result = await transformSapConcurResponse(response)
  const { data } = result.output
  if (!isRecordLike(data)) return result
  const formFields = data.formFields
  if (!Array.isArray(formFields)) return result
  return { ...result, output: { ...result.output, data: formFields } }
}

/**
 * Path of an Expense Report v4 resource under `reports/{reportId}` (`suffix` starts with `/`).
 * With a user ID it is the user-token form `/users/{userId}/context/{contextType}/reports/...`,
 * which needs a context type; without one it is the documented system-user (company token) form
 * `/expensereports/v4/reports/...`.
 */
export function reportResourcePath(
  params: { userId?: string; contextType?: string; reportId: string },
  suffix: string
): string {
  const reportPath = `reports/${safeUrlPathSegment(params.reportId, 'reportId')}${suffix}`
  if (!params.userId?.trim()) return `/expensereports/v4/${reportPath}`
  const userId = safeUrlPathSegment(params.userId, 'userId')
  const contextType = safeUrlPathSegment(params.contextType ?? '', 'contextType')
  return `/expensereports/v4/users/${userId}/context/${contextType}/${reportPath}`
}

export function trimRequired(value: string | undefined, name: string): string {
  if (!value || !value.trim()) {
    throw new Error(`${name} is required`)
  }
  return value.trim()
}

/** Expense Report v4 `Amount` object. */
export const reportAmountOutputProperties: Record<string, OutputProperty> = {
  value: { type: 'number', description: 'Amount value', optional: true },
  currencyCode: { type: 'string', description: 'ISO 4217 currency code', optional: true },
}

/** Attendees v4 `Attendees` response (`{ items, nextPage }`), shared by list and get. */
export const attendeesResponseOutputProperties: Record<string, OutputProperty> = {
  items: {
    type: 'array',
    description:
      'Attendees. Each item also carries any configured custom1 to custom25 fields as { type, value, code, listItemId }',
    items: {
      type: 'json',
      properties: {
        id: { type: 'string', description: 'Attendee UUID (v4 only, not usable with v3)' },
        uri: { type: 'string', description: 'Attendee resource URI' },
        attendeeTypeCode: {
          type: 'string',
          description: 'Attendee type code (e.g. EMPLOYEE, SPOUSE, BUSGUEST)',
        },
        firstName: { type: 'string', description: 'First name' },
        lastName: { type: 'string', description: 'Last name' },
        middleInitial: { type: 'string', description: 'Middle initial', optional: true },
        suffix: { type: 'string', description: 'Name suffix', optional: true },
        preferredName: {
          type: 'string',
          description: 'Preferred name (reserved, currently inactive)',
          optional: true,
        },
        title: { type: 'string', description: 'Title', optional: true },
        company: { type: 'string', description: 'Company name', optional: true },
        externalId: { type: 'string', description: 'External identifier', optional: true },
        currencyCode: { type: 'string', description: 'ISO 4217 currency code for amounts' },
        totalAmountYtd: {
          type: 'number',
          description: 'Total amount spent on the attendee this calendar year',
        },
        totalAmountPrevYear: {
          type: 'number',
          description: 'Total amount spent on the attendee last calendar year',
        },
        hasExceptionsYtd: {
          type: 'boolean',
          description: 'Whether the attendee has yearly-limit exceptions this year',
        },
        hasExceptionsPrevYear: {
          type: 'boolean',
          description: 'Whether the attendee had yearly-limit exceptions last year',
        },
        versionNumber: { type: 'number', description: 'Attendee version number' },
        ownerName: { type: 'string', description: 'Owner name (lastName, firstName)' },
        ownerUserId: { type: 'string', description: 'Owner user UUID' },
      },
    },
  },
  nextPage: {
    type: 'string',
    description: 'URI of the next page of results, absent on the last page',
    optional: true,
  },
}
