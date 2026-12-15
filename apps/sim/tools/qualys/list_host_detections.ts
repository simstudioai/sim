import {
  QUALYS_DETECTION_HOST_OUTPUT_PROPERTIES,
  QUALYS_HOST_PAGE_OUTPUTS,
} from '@/tools/qualys/outputs'
import type {
  QualysListHostDetectionsParams,
  QualysListHostDetectionsResponse,
} from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysListHostDetectionsTool: InternalToolConfig<
  QualysListHostDetectionsParams,
  QualysListHostDetectionsResponse
> = {
  id: 'qualys_list_host_detections',
  name: 'Qualys List Host Detections',
  description:
    'List vulnerability detections per host from Qualys VMDR, with the Qualys Detection Score, the CISA Known Exploited Vulnerabilities flag and due date, and asset IDs. Covers Windows, Linux and Mac. Returns one page; pass nextIdMin back as idMin for the next.',
  version: '1.0.0',
  effect: 'read',

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    qids: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only these QIDs, comma separated, ranges allowed (for example 105943,90000-90010)',
    },
    severities: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only these severities, 1 to 5, comma separated or a range (for example 4-5)',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only these statuses, comma separated: New, Active, Fixed, Re-Opened (default New,Active,Re-Opened)',
    },
    detectionUpdatedSince: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only detections updated since this UTC date, YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ',
    },
    osPattern: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only hosts whose operating system matches this regular expression, for example ^Windows',
    },
    hostIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only these VMDR host IDs, comma separated, ranges allowed',
    },
    idMin: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Start from this host ID; pass the previous page's nextIdMin",
    },
    tagNames: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only hosts with these asset tags, comma separated tag names',
    },
    tagMatch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'With tagNames: any (default) or all',
    },
    includeResults: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: "Include each detection's scan evidence (longer output)",
    },
    truncationLimit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Hosts per page, 1 to 1000 (default 100)',
    },
  },

  operation: {
    input: (params) => ({
      operation: 'qualys_list_host_detections',
      accessToken: params.accessToken,
      domain: params.domain,
      qids: params.qids,
      severities: params.severities,
      status: params.status,
      detectionUpdatedSince: params.detectionUpdatedSince,
      osPattern: params.osPattern,
      hostIds: params.hostIds,
      idMin: params.idMin,
      tagNames: params.tagNames,
      tagMatch: params.tagMatch,
      includeResults: params.includeResults,
      truncationLimit: params.truncationLimit,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysListHostDetectionsResponse>(
    'Failed to list Qualys host detections'
  ),

  outputs: {
    hosts: {
      type: 'array',
      description: 'Hosts in this page, each with its detections',
      items: { type: 'object', properties: QUALYS_DETECTION_HOST_OUTPUT_PROPERTIES },
    },
    ...QUALYS_HOST_PAGE_OUTPUTS,
  },
}
