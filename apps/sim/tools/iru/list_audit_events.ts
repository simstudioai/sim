import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { IruListAuditEventsParams, IruListAuditEventsResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  iruHeaders,
  iruNextCursor,
  iruUrl,
  iruWholeNumber,
  textOrNull,
  withoutIruSecrets,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

const MAX_EVENTS_PER_PAGE = 500

export const iruListAuditEventsTool: ToolConfig<
  IruListAuditEventsParams,
  IruListAuditEventsResponse
> = {
  id: 'iru_list_audit_events',
  name: 'Iru List Audit Events',
  description:
    'List Iru audit log events: blueprint and library item changes, access to FileVault and recovery keys, device enrollment and removal, directory user changes, and vulnerability and EDR events. Fields named as a PIN, passcode, recovery key, or enrollment code are removed.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.IRU_ERRORS,
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Earliest event time, as a date (2024-11-26) or ISO 8601 timestamp',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Latest event time, as a date (2024-12-06) or ISO 8601 timestamp',
    },
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'occurred_at or id, prefixed with - for newest first (default oldest first)',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Events per page, 1 to ${MAX_EVENTS_PER_PAGE}`,
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextCursor from the previous page',
    },
  },
  request: {
    url: (params) =>
      iruUrl(params, '/audit/events', {
        start_date: params.startDate,
        end_date: params.endDate,
        sort_by: params.sortBy,
        limit: iruWholeNumber(params.limit, 'Limit', 1, MAX_EVENTS_PER_PAGE),
        cursor: params.cursor,
      }),
    method: 'GET',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: IRU_READ_RETRY,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    if (!Array.isArray(data.results)) throw new Error('Iru returned an unexpected audit log')
    return {
      success: true,
      output: {
        events: data.results.map((value) => {
          const event = toRecord(value)
          return {
            id: textOrNull(event.id),
            action: textOrNull(event.action),
            occurredAt: textOrNull(event.occurred_at),
            actorId: textOrNull(event.actor_id),
            actorType: textOrNull(event.actor_type),
            targetId: textOrNull(event.target_id),
            targetType: textOrNull(event.target_type),
            targetComponent: textOrNull(event.target_component),
            newState: withoutIruSecrets(event.new_state),
            metadata: withoutIruSecrets(event.metadata),
          }
        }),
        nextCursor: iruNextCursor(data.next),
      },
    }
  },
  outputs: {
    events: {
      type: 'array',
      description: 'Audit events on this page',
      items: {
        type: 'json',
        properties: {
          id: { type: 'string', description: 'Event ID', nullable: true },
          action: {
            type: 'string',
            description: 'What happened, such as create, update, or delete',
            nullable: true,
          },
          occurredAt: { type: 'string', description: 'When it happened', nullable: true },
          actorId: { type: 'string', description: 'Who did it', nullable: true },
          actorType: { type: 'string', description: 'Kind of actor, such as user', nullable: true },
          targetId: { type: 'string', description: 'ID of what changed', nullable: true },
          targetType: {
            type: 'string',
            description: 'Kind of target, such as blueprint, library_item, or device',
            nullable: true,
          },
          targetComponent: {
            type: 'string',
            description: 'Part of the target that changed, such as library_items',
            nullable: true,
          },
          newState: {
            type: 'json',
            description:
              'State after the change, without fields named as a PIN, passcode, recovery key, or enrollment code',
            nullable: true,
          },
          metadata: {
            type: 'json',
            description:
              'Extra event metadata, without fields named as a PIN, passcode, recovery key, or enrollment code',
            nullable: true,
          },
        },
      },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page, or null on the last page',
      nullable: true,
    },
  },
}
