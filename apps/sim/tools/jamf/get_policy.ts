import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfGetPolicyParams, JamfGetPolicyResponse } from '@/tools/jamf/types'
import {
  JAMF_SCRIPT_PARAMETERS,
  jamfAuthParams,
  jamfClassicArray,
  jamfClassicEntries,
  jamfClassicRecord,
  jamfId,
  jamfOAuth,
  jamfReadRequest,
  jamfText,
  jamfUrl,
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { OutputProperty, ToolConfig } from '@/tools/types'

type NamedRef = { id: number | null; name: string | null }

function namedRef(value: unknown): NamedRef | null {
  const record = toRecordOrNull(value)
  return record && { id: toNumberOrNull(record.id), name: toStringOrNull(record.name) }
}

/** A Classic list of id and name pairs, each entry possibly nested under `key`. */
function namedRefs(value: unknown, key: string): NamedRef[] {
  return jamfClassicEntries(value, key).map((entry) => ({
    id: toNumberOrNull(entry.id),
    name: toStringOrNull(entry.name),
  }))
}

/**
 * Names from a Classic list whose entries carry no id: excluded users (`{ user: { name } }`) and the
 * user groups a policy is limited to (`{ user_group: 'Teachers' }`, or a bare `'Teachers'`). As in
 * `jamfClassicEntries`, an entry may come without its wrapper, and one that names nothing is refused.
 */
function names(value: unknown, key: string): string[] {
  return jamfClassicArray(value, key).map((entry) => {
    const item = isRecordLike(entry) && key in entry ? entry[key] : entry
    const name = toStringOrNull(isRecordLike(item) ? item.name : item)
    if (!name) throw new Error('Jamf Pro returned an unexpected response')
    return name
  })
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

/** Targets that narrow a scope or exclude from it beyond Macs and their places. */
function userAndNetworkTargets(scope: Record<string, unknown>) {
  return {
    userGroups: namedRefs(scope.user_groups, 'user_group'),
    networkSegments: namedRefs(scope.network_segments, 'network_segment'),
    ibeacons: namedRefs(scope.ibeacons, 'ibeacon'),
  }
}

/** A section of a Classic record: empty when Jamf leaves it out, refused when it is not a record. */
function section(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null || value === '') return {}
  if (!isRecordLike(value)) throw new Error('Jamf Pro returned an unexpected response')
  return value
}

/** Classic's policy in camelCase, without printers, dock items, account maintenance and disk encryption. */
function readPolicy(
  policy: Record<string, unknown>,
  includeScriptParameters: boolean
): JamfGetPolicyResponse['output']['policy'] {
  const general = section(policy.general)
  const scope = section(policy.scope)
  const limitations = section(scope.limitations)
  const exclusions = section(scope.exclusions)
  const selfService = section(policy.self_service)
  const userInteraction = section(policy.user_interaction)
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
        logout: toBooleanOrNull(general.trigger_logout),
        networkStateChanged: toBooleanOrNull(general.trigger_network_state_changed),
        customEvent: jamfText(general.trigger_other) ?? null,
      },
      category: namedRef(general.category),
      site: namedRef(general.site),
    },
    scope: {
      allComputers: toBooleanOrNull(scope.all_computers),
      ...targets(scope),
      limitToUserGroups: names(section(scope.limit_to_users).user_groups, 'user_group'),
      limitations: {
        users: namedRefs(limitations.users, 'user'),
        ...userAndNetworkTargets(limitations),
      },
      exclusions: {
        ...targets(exclusions),
        users: names(exclusions.users, 'user'),
        ...userAndNetworkTargets(exclusions),
      },
    },
    selfService: {
      enabled: toBooleanOrNull(selfService.use_for_self_service),
      displayName: toStringOrNull(selfService.self_service_display_name),
      description: toStringOrNull(selfService.self_service_description),
      categories: namedRefs(selfService.self_service_categories, 'category'),
    },
    scripts: jamfClassicEntries(policy.scripts, 'script').map((script) => ({
      id: toNumberOrNull(script.id),
      name: toStringOrNull(script.name),
      priority: toStringOrNull(script.priority),
      ...(includeScriptParameters && {
        parameters: Object.fromEntries(
          JAMF_SCRIPT_PARAMETERS.map((parameter) => [parameter, toStringOrNull(script[parameter])])
        ),
      }),
    })),
    packages: jamfClassicEntries(section(policy.package_configuration).packages, 'package').map(
      (item) => ({
        id: toNumberOrNull(item.id),
        name: toStringOrNull(item.name),
        action: toStringOrNull(item.action),
      })
    ),
    userInteraction: {
      messageStart: toStringOrNull(userInteraction.message_start),
      allowUserToDefer: toBooleanOrNull(userInteraction.allow_user_to_defer),
      messageFinish: toStringOrNull(userInteraction.message_finish),
    },
  }
}

const NAMED_REF = {
  type: 'object',
  properties: {
    id: { type: 'number', description: 'ID', nullable: true },
    name: { type: 'string', description: 'Name', nullable: true },
  },
} as const satisfies OutputProperty

function namedRefsOutput(description: string): OutputProperty {
  return { type: 'array', description, items: NAMED_REF }
}

function namesOutput(description: string): OutputProperty {
  return { type: 'array', description, items: { type: 'string', description: 'Name' } }
}

/** Places and groups a policy's scope and its exclusions both name. */
const TARGET_OUTPUTS = {
  computers: namedRefsOutput('Computers'),
  computerGroups: namedRefsOutput('Computer groups'),
  buildings: namedRefsOutput('Buildings'),
  departments: namedRefsOutput('Departments'),
}

/** User and network targets a policy's limitations and its exclusions both name. */
const USER_AND_NETWORK_OUTPUTS = {
  userGroups: namedRefsOutput('User groups'),
  networkSegments: namedRefsOutput('Network segments'),
  ibeacons: namedRefsOutput('iBeacons'),
}

const NULLABLE_BOOLEAN = { type: 'boolean', nullable: true } as const
const NULLABLE_STRING = { type: 'string', nullable: true } as const

/** @see https://developer.jamf.com/jamf-pro/reference/findpoliciesbyid */
export const jamfGetPolicyTool: ToolConfig<JamfGetPolicyParams, JamfGetPolicyResponse> = {
  id: 'jamf_get_policy',
  name: 'Jamf Get Policy',
  description:
    'Read what a policy does and which Macs it targets: triggers, scope, Self Service, scripts, packages, and user messages. No API runs a policy; a Mac runs it at check-in, on its custom event, or from Self Service',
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
    includeScriptParameters: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description:
        'Also return the values passed to each script, which can hold passwords or API keys an admin entered',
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
  transformResponse: async (response, params) => {
    const body = await readJamfRecord(response)
    if (body.policy !== undefined && !isRecordLike(body.policy)) {
      throw new Error('Jamf Pro returned an unexpected response')
    }
    const policy = jamfClassicRecord(body, 'policy')
    if (!isRecordLike(policy.general)) {
      throw new Error('Jamf Pro returned an unexpected response')
    }
    return {
      success: true,
      output: { policy: readPolicy(policy, params?.includeScriptParameters === true) },
    }
  },
  outputs: {
    policy: {
      type: 'object',
      description: 'The policy',
      properties: {
        id: { type: 'number', description: 'Policy ID', nullable: true },
        general: {
          type: 'object',
          description: 'Name, enabled, frequency, triggers, category, and site',
          properties: {
            name: { ...NULLABLE_STRING, description: 'Name' },
            enabled: { ...NULLABLE_BOOLEAN, description: 'Whether the policy is enabled' },
            frequency: { ...NULLABLE_STRING, description: 'How often it runs on a Mac' },
            triggers: {
              type: 'object',
              description: 'Events that run it',
              properties: {
                checkin: { ...NULLABLE_BOOLEAN, description: 'At recurring check-in' },
                enrollmentComplete: { ...NULLABLE_BOOLEAN, description: 'When enrollment ends' },
                login: { ...NULLABLE_BOOLEAN, description: 'At login' },
                startup: { ...NULLABLE_BOOLEAN, description: 'At startup' },
                logout: { ...NULLABLE_BOOLEAN, description: 'At logout' },
                networkStateChanged: {
                  ...NULLABLE_BOOLEAN,
                  description: 'When the network state changes',
                },
                customEvent: {
                  ...NULLABLE_STRING,
                  description: 'The event name a Mac passes to jamf policy -event',
                },
              },
            },
            category: { ...NAMED_REF, description: 'Category', nullable: true },
            site: { ...NAMED_REF, description: 'Site', nullable: true },
          },
        },
        scope: {
          type: 'object',
          description: 'Who gets it',
          properties: {
            allComputers: { ...NULLABLE_BOOLEAN, description: 'Whether it targets every Mac' },
            ...TARGET_OUTPUTS,
            limitToUserGroups: namesOutput('Names of the user groups the policy is limited to'),
            limitations: {
              type: 'object',
              description: 'Only Macs that also match these',
              properties: { users: namedRefsOutput('Users'), ...USER_AND_NETWORK_OUTPUTS },
            },
            exclusions: {
              type: 'object',
              description: 'Excluded from the scope',
              properties: {
                ...TARGET_OUTPUTS,
                users: namesOutput('Names of excluded users'),
                ...USER_AND_NETWORK_OUTPUTS,
              },
            },
          },
        },
        selfService: {
          type: 'object',
          description: 'Self Service settings',
          properties: {
            enabled: { ...NULLABLE_BOOLEAN, description: 'Whether it is offered in Self Service' },
            displayName: { ...NULLABLE_STRING, description: 'Name shown in Self Service' },
            description: { ...NULLABLE_STRING, description: 'Description shown in Self Service' },
            categories: namedRefsOutput('Self Service categories'),
          },
        },
        scripts: {
          type: 'array',
          description: 'Scripts it runs',
          items: {
            type: 'object',
            properties: {
              ...NAMED_REF.properties,
              priority: { ...NULLABLE_STRING, description: 'When it runs: Before or After' },
              parameters: {
                type: 'object',
                optional: true,
                description:
                  'Values passed to the script, only when Include Script Parameters is on',
                properties: Object.fromEntries(
                  JAMF_SCRIPT_PARAMETERS.map((parameter) => [
                    parameter,
                    { ...NULLABLE_STRING, description: `Script ${parameter}` },
                  ])
                ),
              },
            },
          },
        },
        packages: {
          type: 'array',
          description: 'Packages it installs',
          items: {
            type: 'object',
            properties: {
              ...NAMED_REF.properties,
              action: { ...NULLABLE_STRING, description: 'What it does with the package' },
            },
          },
        },
        userInteraction: {
          type: 'object',
          description: 'Messages to the user',
          properties: {
            messageStart: { ...NULLABLE_STRING, description: 'Message before it runs' },
            allowUserToDefer: { ...NULLABLE_BOOLEAN, description: 'Whether the user may defer' },
            messageFinish: { ...NULLABLE_STRING, description: 'Message after it runs' },
          },
        },
      },
    },
  },
}
