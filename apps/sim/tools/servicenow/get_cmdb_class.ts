import { ErrorExtractorId } from '@/tools/error-extractors'
import { ciClassParam } from '@/tools/servicenow/create_ci'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowGetCmdbClassParams,
  ServiceNowGetCmdbClassResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  readRecord,
  readRecordArray,
  readString,
  toRecordObject,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getCmdbClassTool: ToolConfig<
  ServiceNowGetCmdbClassParams,
  ServiceNowGetCmdbClassResponse
> = {
  id: 'servicenow_get_cmdb_class',
  name: 'Get ServiceNow CMDB Class',
  description:
    'Read the metadata of a CMDB class through the CMDB Meta API: its fields (with type, label, and whether each is mandatory or read-only), parent and child classes, relationship rules, and identification rules. Use it to learn which attributes a CI of that class accepts.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    ...ciClassParam,
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      return `${baseUrl}/api/now/cmdb/meta/${safeUrlPathSegment(params.ciClass, 'ciClass')}`
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const result = toRecordObject(data.result)
    const children = Array.isArray(result.children)
      ? result.children.filter((child): child is string => typeof child === 'string')
      : []

    return {
      success: true,
      output: {
        name: readString(result, 'name'),
        label: readString(result, 'label'),
        parent: readString(result, 'parent'),
        children,
        isExtendable: typeof result.is_extendable === 'boolean' ? result.is_extendable : null,
        icon: readString(result, 'icon'),
        iconUrl: readString(result, 'icon_url'),
        attributes: readRecordArray(result, 'attributes'),
        relationshipRules: readRecordArray(result, 'relationship_rules'),
        identificationRules: readRecord(result, 'identification_rules'),
      },
    }
  },

  outputs: {
    name: { type: 'string', description: 'Table/class name', nullable: true },
    label: { type: 'string', description: 'Class display name', nullable: true },
    parent: { type: 'string', description: 'Parent class name', nullable: true },
    children: {
      type: 'array',
      description: 'Classes extended from this class',
      items: { type: 'string', description: 'Child class name' },
    },
    isExtendable: {
      type: 'boolean',
      description: 'Whether the class can be extended to create other classes',
      nullable: true,
    },
    icon: { type: 'string', description: 'sys_id of the class icon', nullable: true },
    iconUrl: { type: 'string', description: 'Class icon URL', nullable: true },
    attributes: {
      type: 'array',
      description: 'Fields available on the class table',
      items: {
        type: 'object',
        properties: {
          element: { type: 'string', description: 'Column name' },
          label: { type: 'string', description: 'Column label' },
          type: { type: 'string', description: 'Field type, e.g. string, integer, glide_date' },
          max_length: { type: 'string', description: 'Maximum length' },
          default_value: {
            type: 'string',
            description: 'Default value, or null',
            nullable: true,
          },
          is_mandatory: { type: 'string', description: '"true" when the field is mandatory' },
          is_read_only: { type: 'string', description: '"true" when the field is read-only' },
          is_inherited: {
            type: 'string',
            description: '"true" when the field is inherited from a parent class',
          },
          is_display: {
            type: 'string',
            description: '"true" when the field is the display field',
          },
        },
      },
    },
    relationshipRules: {
      type: 'array',
      description: 'Relationship rules between this class and other CMDB classes',
      items: {
        type: 'object',
        properties: {
          parent: { type: 'string', description: 'Parent class name' },
          relation_type: { type: 'string', description: 'sys_id of the relationship type' },
          child: { type: 'string', description: 'Child class name' },
        },
      },
    },
    identificationRules: {
      type: 'json',
      description:
        'Identification rule for the class, e.g. {name, description, applies_to, active, is_independent, identifiers: [...], related_rules: [...]}, where each identifier has table, attributes, condition, order, and matching flags',
      nullable: true,
    },
  },
}
