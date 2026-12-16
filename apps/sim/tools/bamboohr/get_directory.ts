import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRGetDirectoryParams,
  BambooHRGetDirectoryResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRRequestedFields,
  bambooHRUrl,
  pickBambooHRFields,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Directory fields returned when none are named: identity and work contact details, which the
 * directory publishes to every employee it is shared with. BambooHR does not document its directory
 * field ids, so the missingFields output names any of these a company does not publish.
 */
const DEFAULT_FIELDS = [
  'displayName',
  'firstName',
  'lastName',
  'jobTitle',
  'department',
  'division',
  'location',
  'workEmail',
  'supervisor',
]

export const bamboohrGetDirectoryTool: ToolConfig<
  BambooHRGetDirectoryParams,
  BambooHRGetDirectoryResponse
> = {
  id: 'bamboohr_get_directory',
  name: 'BambooHR Get Directory',
  description:
    'Get chosen fields of the published BambooHR company directory, such as names, job titles, departments, work contact details, and managers. It leaves out inactive and hidden employees, so use List Employees for a full roster.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    fields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Directory fields to return, comma-separated, from the ids in the fields output. Defaults to displayName, firstName, lastName, jobTitle, department, division, location, workEmail, and supervisor',
    },
    includeFuture: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also return employees whose hire date is in the future',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(params, '/api/v1/employees/directory', {
        onlyCurrent: params.includeFuture ? false : undefined,
      }),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response, params) => {
    const { fields, employees } = toRecord(await response.json())
    const requested = bambooHRRequestedFields(params?.fields, DEFAULT_FIELDS).filter(
      (field) => field !== 'photoUrl'
    )
    const published = toArray(fields)
      .map(toRecord)
      .filter(({ id }) => id !== 'photoUrl')
      .map(({ id, name, type }) => ({
        id: toStringOrNull(id),
        name: toStringOrNull(name),
        type: toStringOrNull(type),
      }))
    return {
      success: true,
      output: {
        fields: published,
        missingFields: requested.filter((field) => !published.some(({ id }) => id === field)),
        employees: toArray(employees).map((employee) =>
          pickBambooHRFields(toRecord(employee), requested, ['id'])
        ),
      },
    }
  },

  outputs: {
    fields: {
      type: 'array',
      description: 'Fields this company publishes',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Field key on each employee', nullable: true },
          name: { type: 'string', description: 'Field label', nullable: true },
          type: { type: 'string', description: 'Field type', nullable: true },
        },
      },
    },
    missingFields: {
      type: 'array',
      description: 'Requested fields this company does not publish in its directory',
      items: { type: 'string' },
    },
    employees: {
      type: 'array',
      description: 'Employees: their id and the requested fields, keyed by field id',
      items: { type: 'object', open: true },
    },
  },
}
