import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { omit, toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHREmployee,
  BambooHRListEmployeesParams,
  BambooHRListEmployeesResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRIdOrNull,
  bambooHRUrl,
  parseBambooHRNames,
  parseBambooHRObject,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

type FilterScalar = string | number | boolean

const isFilterScalar = (value: unknown): value is FilterScalar =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'

/** BambooHR filters are flat: one value per field, or a list joined with commas (`ids`). */
function filterValue(field: string, value: unknown): string {
  if (isFilterScalar(value)) return String(value)
  if (Array.isArray(value) && value.every(isFilterScalar)) return value.join(',')
  throw new Error(`Filter "${field}" must be a text, number, or list value`)
}

/** `photoUrl` is left out: BambooHR always sends it, and it opens the photo without signing in. */
const EMPLOYEE_DEFAULT_FIELDS = [
  'employeeId',
  'firstName',
  'lastName',
  'preferredName',
  'photoUrl',
  'jobTitleName',
  'status',
  '_restrictedFields',
]

/** Filter keys that need no `fields` entry: `ids` names no field, and the rest always return. */
const FIELDS_NOT_REQUESTED: ReadonlySet<string> = new Set(['ids', ...EMPLOYEE_DEFAULT_FIELDS])

/** Maps one List Employees record, keeping the fields the caller asked for apart. */
function mapBambooHREmployee(value: unknown): BambooHREmployee {
  const employee = toRecord(value)
  return {
    employeeId: bambooHRIdOrNull(employee.employeeId),
    firstName: toStringOrNull(employee.firstName),
    lastName: toStringOrNull(employee.lastName),
    preferredName: toStringOrNull(employee.preferredName),
    jobTitleName: toStringOrNull(employee.jobTitleName),
    status: toStringOrNull(employee.status),
    fields: omit(employee, EMPLOYEE_DEFAULT_FIELDS),
    restrictedFields: toArray(employee._restrictedFields).map(String),
  }
}

export const bamboohrListEmployeesTool: ToolConfig<
  BambooHRListEmployeesParams,
  BambooHRListEmployeesResponse
> = {
  id: 'bamboohr_list_employees',
  name: 'BambooHR List Employees',
  description:
    'List BambooHR employees with filters and chosen fields. Text filters match substrings, so confirm the returned value before acting on a match. Values you may not see are null and named in restrictedFields, and filtering on a field you may not see drops employees, so a missing employee does not prove they left.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    filters: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filters as a JSON object, all of which must match, such as {"status": "active"} or {"ids": [123, 124]}. Text fields such as workEmail, displayName, and employeeNumber match any value that contains the text, case-insensitively, so {"workEmail": "jo@acme.com"} also finds bojo@acme.com. Each filtered field that BambooHR can return comes back in fields; check it equals what you searched for before acting on a match',
    },
    fields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Extra fields to return, comma-separated, such as workEmail, hireDate. Filtered fields are added. Only name what you need: values appear in run logs',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Fields to sort by, comma-separated, with - for descending: employeeId, firstName, lastName, preferredName, jobTitleName, status',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Employees per page, up to 2500. Defaults to 250',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextCursor from the previous page',
    },
  },

  request: {
    url: (params) => {
      const filters = parseBambooHRObject(params.filters, 'Filters')
      // Text filters match substrings, so each filtered field comes back for the caller to check.
      const fields = new Set(parseBambooHRNames(params.fields))
      for (const field of Object.keys(filters)) {
        if (!FIELDS_NOT_REQUESTED.has(field)) fields.add(field)
      }
      return bambooHRUrl(params, '/api/v1/employees', {
        ...Object.fromEntries(
          Object.entries(filters).map(([field, value]) => [
            `filter[${field}]`,
            filterValue(field, value),
          ])
        ),
        fields: [...fields].join(','),
        sort: params.sort?.trim(),
        'page[limit]': params.limit,
        'page[after]': params.after?.trim(),
      })
    },
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const { data, meta } = toRecord(await response.json())
    return {
      success: true,
      output: {
        employees: toArray(data).map(mapBambooHREmployee),
        total: toNumberOrNull(toRecord(meta).total),
        nextCursor: toStringOrNull(toRecord(toRecord(meta).page).nextCursor),
      },
    }
  },

  outputs: {
    employees: {
      type: 'array',
      description: 'Employees on this page',
      items: {
        type: 'object',
        properties: {
          employeeId: { type: 'string', description: 'Internal employee ID', nullable: true },
          firstName: { type: 'string', description: 'First name', nullable: true },
          lastName: { type: 'string', description: 'Last name', nullable: true },
          preferredName: { type: 'string', description: 'Preferred name', nullable: true },
          jobTitleName: { type: 'string', description: 'Job title', nullable: true },
          status: { type: 'string', description: 'Active or Inactive', nullable: true },
          fields: { type: 'json', description: 'The extra fields you asked for, by name' },
          restrictedFields: {
            type: 'array',
            description: 'Fields your BambooHR access hides for this employee',
            items: { type: 'string' },
          },
        },
      },
    },
    total: {
      type: 'number',
      description: 'Employees matching the filters across all pages',
      nullable: true,
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page; null on the last page',
      nullable: true,
    },
  },
}
