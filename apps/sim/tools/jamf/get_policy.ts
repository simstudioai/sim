import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecord, toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfGetPolicyParams, JamfGetPolicyResponse } from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfClassicRecord,
  jamfId,
  jamfOAuth,
  jamfOptionalClassicList,
  jamfReadRequest,
  jamfText,
  jamfUrl,
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

type NamedRef = { id: number | null; name: string | null }

const SCRIPT_PARAMETERS = [4, 5, 6, 7, 8, 9, 10, 11].map((number) => `parameter${number}`)

function namedRef(value: unknown): NamedRef | null {
  const record = toRecordOrNull(value)
  return record && { id: toNumberOrNull(record.id), name: toStringOrNull(record.name) }
}

/** A Classic list of id and name pairs, each entry possibly nested under `key`. */
function namedRefs(value: unknown, key: string): NamedRef[] {
  return jamfOptionalClassicList(value, key).map((entry) => ({
    id: toNumberOrNull(entry.id),
    name: toStringOrNull(entry.name),
  }))
}

/** The scoping targets a policy's scope and its exclusions share. */
function targets(scope: Record<string, unknown>) {
  return {
    computers: namedRefs(scope.computers, 'computer'),
    computerGroups: namedRefs(scope.computer_groups, 'computer_group'),
    buildings: namedRefs(scope.buildings, 'building'),
    departments: namedRefs(scope.departments, 'department'),
  }
}

/** Classic's policy in camelCase, without printers, dock items, account maintenance and disk encryption. */
function readPolicy(policy: Record<string, unknown>): JamfGetPolicyResponse['output']['policy'] {
  const general = toRecord(policy.general)
  const scope = toRecord(policy.scope)
  const selfService = toRecord(policy.self_service)
  const userInteraction = toRecord(policy.user_interaction)
  return {
    id: toNumberOrNull(general.id),
    general: {
      name: toStringOrNull(general.name),
      enabled: toBooleanOrNull(general.enabled),
      frequency: toStringOrNull(general.frequency),
      triggers: {
        checkin: toBooleanOrNull(general.trigger_checkin),
        enrollmentComplete: toBooleanOrNull(general.trigger_enrollment_complete),
        login: toBooleanOrNull(general.trigger_login),
        startup: toBooleanOrNull(general.trigger_startup),
        networkStateChanged: toBooleanOrNull(general.trigger_network_state_changed),
        customEvent: jamfText(general.trigger_other) ?? null,
      },
      category: namedRef(general.category),
      site: namedRef(general.site),
    },
    scope: {
      allComputers: toBooleanOrNull(scope.all_computers),
      ...targets(scope),
      exclusions: targets(toRecord(scope.exclusions)),
    },
    selfService: {
      enabled: toBooleanOrNull(selfService.use_for_self_service),
      displayName: toStringOrNull(selfService.self_service_display_name),
      description: toStringOrNull(selfService.self_service_description),
      categories: namedRefs(selfService.self_service_categories, 'category'),
    },
    scripts: jamfOptionalClassicList(policy.scripts, 'script').map((script) => ({
      id: toNumberOrNull(script.id),
      name: toStringOrNull(script.name),
      priority: toStringOrNull(script.priority),
      parameters: Object.fromEntries(
        SCRIPT_PARAMETERS.map((parameter) => [parameter, toStringOrNull(script[parameter])])
      ),
    })),
    packages: jamfOptionalClassicList(
      toRecord(policy.package_configuration).packages,
      'package'
    ).map((item) => ({
      id: toNumberOrNull(item.id),
      name: toStringOrNull(item.name),
      action: toStringOrNull(item.action),
    })),
    userInteraction: {
      messageStart: toStringOrNull(userInteraction.message_start),
      allowUserToDefer: toBooleanOrNull(userInteraction.allow_users_to_defer),
      messageFinish: toStringOrNull(userInteraction.message_finish),
    },
  }
}

const NAMED_REFS = {
  type: 'array',
  description: 'Entries (id, name)',
} as const

export const jamfGetPolicyTool: ToolConfig<JamfGetPolicyParams, JamfGetPolicyResponse> = {
  id: 'jamf_get_policy',
  name: 'Jamf Get Policy',
  description:
    "Read what a policy does and which Macs it targets: triggers, scope, Self Service, scripts, packages, and user messages. No API runs a policy now: it runs at a Mac's next check-in (every 15 minutes by default, plus up to 5 minutes), when the Mac fires its custom event, or from Self Service",
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    policyId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Jamf Pro policy ID (a number) from List Policies',
    },
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'JSSResource',
        `/policies/id/${jamfId(params.policyId, 'Policy ID')}`
      ),
  },
  transformResponse: async (response) => {
    const policy = jamfClassicRecord(await readJamfRecord(response), 'policy')
    return { success: true, output: { policy: readPolicy(policy) } }
  },
  outputs: {
    policy: {
      type: 'object',
      description: 'The policy',
      properties: {
        id: { type: 'number', description: 'Policy ID' },
        general: {
          type: 'object',
          description: 'Name, enabled, frequency, category, site, and triggers',
          properties: {
            name: { type: 'string', description: 'Name' },
            enabled: { type: 'boolean', description: 'Whether the policy is enabled' },
            frequency: { type: 'string', description: 'How often it runs on a Mac' },
            triggers: {
              type: 'object',
              description:
                'Events that run it: checkin, enrollmentComplete, login, startup, networkStateChanged, and customEvent (the name a Mac passes to jamf policy -event)',
            },
            category: { type: 'object', description: 'Category (id, name)' },
            site: { type: 'object', description: 'Site (id, name)' },
          },
        },
        scope: {
          type: 'object',
          description: 'Who gets it',
          properties: {
            allComputers: { type: 'boolean', description: 'Whether it targets every Mac' },
            computers: NAMED_REFS,
            computerGroups: NAMED_REFS,
            buildings: NAMED_REFS,
            departments: NAMED_REFS,
            exclusions: {
              type: 'object',
              description: 'Excluded computers, computerGroups, buildings, and departments',
            },
          },
        },
        selfService: {
          type: 'object',
          description: 'Self Service settings (enabled, displayName, description, categories)',
        },
        scripts: {
          type: 'array',
          description: 'Scripts it runs (id, name, priority, parameters 4 to 11)',
        },
        packages: { type: 'array', description: 'Packages it installs (id, name, action)' },
        userInteraction: {
          type: 'object',
          description: 'Messages to the user (messageStart, allowUserToDefer, messageFinish)',
        },
      },
    },
  },
}
