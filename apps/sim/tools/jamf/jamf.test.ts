import { describe, expect, it } from 'vitest'
import { redactErrorData } from '@/tools/error-extractors'
import * as jamfTools from '@/tools/jamf'
import { jamfGroupMembersXml, jamfUrl, readJamfRecord } from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

const INSTANCE = 'https://acme.jamfcloud.com'

/** Params every disruptive tool accepts, so each call fails only on its confirmation. */
const params = {
  accessToken: 'token',
  instanceUrl: INSTANCE,
  computerId: '7',
  mobileDeviceId: '7',
  deviceId: '7',
  managementId: '9932fad3-29e9-4b71-bc7c-77dcefce819d',
  patchPolicyId: '3',
}

const disruptive = [
  jamfTools.jamfRestartDeviceTool,
  jamfTools.jamfLockDeviceTool,
  jamfTools.jamfEnableLostModeTool,
  jamfTools.jamfUnmanageComputerTool,
  jamfTools.jamfUnmanageMobileDeviceTool,
  jamfTools.jamfEraseComputerTool,
  jamfTools.jamfEraseMobileDeviceTool,
  jamfTools.jamfCreateSoftwareUpdatePlanTool,
  jamfTools.jamfRetryPatchPolicyTool,
]

function urlOf(tool: (typeof disruptive)[number], confirmed: unknown): string {
  const build = tool.request.url as (input: unknown) => string
  return build({
    ...params,
    confirmAction: confirmed,
    confirmLock: confirmed,
    confirmUnmanage: confirmed,
    confirmErase: confirmed,
  })
}

describe('Jamf device actions', () => {
  it.each(disruptive)('$id refuses to run unconfirmed and never retries', (tool) => {
    for (const unconfirmed of [undefined, false, 'false', 'true', 1]) {
      expect(() => urlOf(tool, unconfirmed)).toThrow('Turn on Confirm')
    }
    expect(urlOf(tool, true)).toMatch(/^https:\/\/acme\.jamfcloud\.com\/api\//)
    expect(tool.request.retry).toEqual({ enabled: false })
  })
})

describe('Jamf lock, unmanage, and erase', () => {
  it.each([
    jamfTools.jamfLockDeviceTool,
    jamfTools.jamfUnmanageComputerTool,
    jamfTools.jamfUnmanageMobileDeviceTool,
    jamfTools.jamfEraseComputerTool,
    jamfTools.jamfEraseMobileDeviceTool,
  ])('$id ignores a confirmation given for a milder action', (tool) => {
    const build = tool.request.url as (input: unknown) => string
    expect(() => build({ ...params, confirmAction: true })).toThrow('Turn on Confirm')
  })
})

describe('Jamf computer lock', () => {
  it('refuses to lock a Mac without a PIN someone knows', () => {
    const body = jamfTools.jamfLockDeviceTool.request.body as (input: unknown) => unknown
    expect(() => body({ ...params, deviceKind: 'computer' })).toThrow('unlock PIN')
    expect(() =>
      body({ ...params, deviceKind: 'computer', unlockPassword: '123456' })
    ).not.toThrow()
  })
})

describe('Jamf request building', () => {
  it.each(['1</id></computer>', '../7', '0', '', '7,x'])(
    'refuses %j as a group member ID',
    (id) => {
      expect(() => jamfGroupMembersXml('computer', 'add', id)).toThrow()
    }
  )

  it.each(['http://acme.jamfcloud.com', 'https://user:pass@acme.example.com', 'ftp://acme.com'])(
    'refuses to send the token to %s',
    (url) => {
      expect(() => jamfUrl(url, 'api', '/v1/x')).toThrow()
    }
  )

  it('keeps a self-hosted context path and drops a pasted API path', () => {
    expect(jamfUrl('https://mdm.example.com:8443/jamf/api', 'JSSResource', '/policies')).toBe(
      'https://mdm.example.com:8443/jamf/JSSResource/policies'
    )
  })
})

describe.each([
  {
    tool: jamfTools.jamfGetComputerTool,
    defaults: ['GENERAL', 'HARDWARE', 'OPERATING_SYSTEM', 'USER_AND_LOCATION'],
    reply: (record: object) => record,
    output: 'computer',
  },
  {
    tool: jamfTools.jamfListComputersTool,
    defaults: ['GENERAL', 'HARDWARE', 'OPERATING_SYSTEM', 'USER_AND_LOCATION'],
    reply: (record: object) => ({ totalCount: 1, results: [record] }),
    output: 'computers.0',
  },
  {
    tool: jamfTools.jamfGetMobileDeviceTool,
    defaults: ['GENERAL', 'HARDWARE', 'USER_AND_LOCATION'],
    reply: (record: object) => ({ totalCount: 1, results: [record] }),
    output: 'mobileDevice',
  },
  {
    tool: jamfTools.jamfListMobileDevicesTool,
    defaults: ['GENERAL', 'HARDWARE', 'USER_AND_LOCATION'],
    reply: (record: object) => ({ totalCount: 1, results: [record] }),
    output: 'mobileDevices.0',
  },
])('Sections of $tool.id', ({ tool, defaults, reply, output }) => {
  const sectionsOf = (sections?: string) => {
    const build = tool.request.url as (input: unknown) => string
    return new URL(build({ ...params, sections })).searchParams.getAll('section')
  }
  const read = async (sections?: string) => {
    const general = { name: 'Mac', extensionAttributes: [{ name: 'Salary band' }] }
    const transform = tool.transformResponse as ToolConfig['transformResponse']
    return transform?.(
      Response.json(reply({ mobileDeviceId: '7', general, extensionAttributes: ['x'] })),
      {
        ...params,
        sections,
      }
    )
  }

  it('asks for a small set by default, and for more only when told to', () => {
    expect(sectionsOf()).toEqual(defaults)
    expect(sectionsOf('security, applications')).toEqual(['SECURITY', 'APPLICATIONS'])
  })

  it('names an unknown section and the ones it can use', () => {
    expect(() => sectionsOf('GENERAL,SALARY')).toThrow(/Unknown section "SALARY".*GENERAL/)
  })

  it('returns extension attributes only when their section is asked for', async () => {
    expect(await read()).toHaveProperty(`output.${output}`, {
      mobileDeviceId: '7',
      general: { name: 'Mac' },
    })
    expect(await read('general,extension_attributes')).toHaveProperty(
      `output.${output}.general.extensionAttributes`,
      [{ name: 'Salary band' }]
    )
  })
})

describe('Jamf responses', () => {
  it('keeps passwords and unlock tokens out of device records', async () => {
    const record = await readJamfRecord(
      Response.json({
        id: '1',
        ios: { security: { unlockToken: 'a', bootstrapToken: 'b', passcodePresent: true } },
        tvos: { airplayPassword: 'c', model: 'Apple TV' },
      })
    )
    expect(record).toEqual({
      id: '1',
      ios: { security: { passcodePresent: true } },
      tvos: { model: 'Apple TV' },
    })
  })

  it('never returns a different mobile device from the one asked for', async () => {
    const transform = jamfTools.jamfGetMobileDeviceTool.transformResponse
    await expect(
      transform?.(Response.json({ totalCount: 1, results: [{ mobileDeviceId: '8' }] }), params)
    ).rejects.toThrow('no mobile device')
  })

  it('drops the HTML page the Classic API answers errors with', () => {
    expect(
      redactErrorData({ status: 409, data: '<html>Conflict</html>' }, 'jamf-errors')
    ).toBeUndefined()
  })
})

/** Runs a tool's response reader on a JSON body, as the executor does. */
async function outputOf(tool: ToolConfig, body: unknown, input: Record<string, unknown> = {}) {
  const transform = tool.transformResponse as ToolConfig['transformResponse']
  const result = await transform?.(Response.json(body), { ...params, ...input })
  return result?.output
}

function urlFor(tool: ToolConfig, input: Record<string, unknown>): URL {
  const build = tool.request.url as (value: unknown) => string
  return new URL(build({ ...params, ...input }))
}

describe('Jamf find computers by application', () => {
  const tool = jamfTools.jamfFindComputersByApplicationTool
  const computer = (id: number) => ({
    id,
    name: `Mac ${id}`,
    udid: `U${id}`,
    serial_number: `S${id}`,
  })
  const installed: [string, number[]][] = [
    ['9.9', [1, 2]],
    ['9.10', [3]],
    ['9.10.0.1', [4]],
    ['9', [2]],
    ['9.10 (Official Build)', [5]],
    ['9.10.0', [6]],
  ]
  const everyMac = [1, 2, 3, 4, 5, 6]
  /** The shape Jamf documents: lists held under one key, a version's Macs each wrapped. */
  const reply = {
    computer_applications: {
      versions: {
        version: installed.map(([number, ids]) => ({
          number,
          computers: ids.map((id) => ({ computer: computer(id) })),
        })),
      },
      unique_computers: { computer: everyMac.map(computer) },
    },
  }
  const matching = async (belowVersion: string) => {
    const output = await outputOf(tool, reply, { applicationName: 'App.app', belowVersion })
    return {
      ids: (output?.matchingComputers ?? []).map((computer: { id: number }) => computer.id),
      unparsed: output?.unparsedVersions,
    }
  }

  it('compares versions by number, so 9.10 is newer than 9.9 and 9.10.0 equals 9.10', async () => {
    expect(await matching('9.10')).toEqual({ ids: [1, 2], unparsed: ['9.10 (Official Build)'] })
    expect(await matching('9.10.0.1')).toEqual({
      ids: [1, 2, 3, 6],
      unparsed: ['9.10 (Official Build)'],
    })
  })

  it('lists a Mac on two older versions once', async () => {
    const { ids } = await matching('9.10')
    expect(ids.filter((id) => id === 2)).toHaveLength(1)
  })

  it('reports no below-version result unless one was asked for', async () => {
    const output = await outputOf(tool, reply, { applicationName: 'App.app' })
    expect(output?.matchingComputers).toBeNull()
    expect(output?.unparsedVersions).toBeNull()
    expect(output?.uniqueComputers).toHaveLength(6)
  })

  it('also reads the bare lists other Classic responses use', async () => {
    const bare = {
      computer_applications: {
        versions: installed.map(([number, ids]) => ({
          version: { number, computers: ids.map((id) => ({ computer: computer(id) })) },
        })),
        unique_computers: everyMac.map((id) => ({ computer: computer(id) })),
      },
    }
    const output = await outputOf(tool, bare, { applicationName: 'App.app', belowVersion: '9.10' })
    expect(output?.uniqueComputers).toHaveLength(6)
    expect(output?.matchingComputers.map((mac: { id: number }) => mac.id)).toEqual([1, 2])
  })

  it.each([
    ['a single version left out of its list', { version: { number: '9.9' } }],
    ['a version wrapper that is not a record', { version: [{ version: '9.9' }] }],
    ['a version without its number', { version: [{ computers: [] }] }],
    [
      'a Mac that names nothing',
      { version: [{ number: '9.9', computers: [{ computer: { udid: 'ABC' } }] }] },
    ],
  ])('refuses %s, rather than reporting no Macs', async (_case, versions) => {
    const unreadable = { computer_applications: { versions } }
    await expect(outputOf(tool, unreadable, { applicationName: 'App.app' })).rejects.toThrow(
      'unexpected response'
    )
  })

  it.each([
    [{ belowVersion: '9.x' }, 'numbers separated by dots'],
    [{ belowVersion: '9.1', version: '9.0' }, 'not both'],
    [{ applicationName: '  ' }, 'Application name is required'],
  ])('refuses %j', (input, message) => {
    expect(() => urlFor(tool, { applicationName: 'App.app', ...input })).toThrow(message)
  })

  it('keeps an app name inside its path segment', () => {
    const url = urlFor(tool, { applicationName: '../../computers/id/1', version: '1/2' })
    expect(url.pathname).toBe(
      '/JSSResource/computerapplications/application/..%2F..%2Fcomputers%2Fid%2F1/version/1%2F2'
    )
  })
})

describe('Jamf computer group allowlist', () => {
  const tool = jamfTools.jamfUpdateComputerGroupMembersTool

  it('changes a group only when a person listed it', () => {
    const write = { groupId: '12', membershipAction: 'add', deviceIds: '7' }
    expect(urlFor(tool, { ...write, allowedGroupIds: '15, 12' }).pathname).toBe(
      '/JSSResource/computergroups/id/12'
    )
    expect(() => urlFor(tool, { ...write, allowedGroupIds: '15' })).toThrow(
      'not in Allowed Group IDs'
    )
    expect(() => urlFor(tool, { ...write, allowedGroupIds: '' })).toThrow('Allowed group IDs')
    expect(() => urlFor(tool, { ...write })).toThrow('Allowed group IDs')
  })
})

describe('Jamf patch policy retry', () => {
  it('sends only numeric computer IDs, and reports what it queued', async () => {
    const tool = jamfTools.jamfRetryPatchPolicyTool
    const body = tool.request.body as (input: unknown) => unknown
    expect(body({ ...params, deviceIds: '7, 8,7' })).toEqual({ deviceIds: ['7', '8'] })
    expect(() => body({ ...params, deviceIds: '7,x' })).toThrow('Each device ID')
    const transform = tool.transformResponse as ToolConfig['transformResponse']
    const result = await transform?.(new Response(null, { status: 204 }), {
      ...params,
      deviceIds: '7,8',
    })
    expect(result?.output).toEqual({ accepted: true, patchPolicyId: '3', deviceIds: ['7', '8'] })
  })
})

describe('Jamf patch filters', () => {
  it('filters the patch report on one version comparison', () => {
    const tool = jamfTools.jamfGetPatchReportTool
    expect(urlFor(tool, { titleId: '4', notVersion: '12.1' }).searchParams.get('filter')).toBe(
      'version!="12.1"'
    )
    expect(() => urlFor(tool, { titleId: '4', version: '12.0', notVersion: '12.1' })).toThrow(
      'not both'
    )
    expect(() => urlFor(tool, { titleId: '4', version: '12"' })).toThrow('quote')
  })

  it('filters patch policy logs only on a field Jamf lets them be filtered on', () => {
    const tool = jamfTools.jamfGetPatchPolicyLogsTool
    const url = urlFor(tool, { computerId: '7', status: 'FAILED' })
    expect(url.searchParams.get('filter')).toBe('deviceId=="7"')
  })
})

describe('Jamf reference reads', () => {
  it('names extension attribute types as computer inventory does', async () => {
    const output = await outputOf(jamfTools.jamfListExtensionAttributesTool, {
      totalCount: 2,
      results: [
        { id: '1', name: 'Warranty', dataType: 'DATE', inputType: 'TEXT' },
        {
          id: '2',
          name: 'Owner',
          dataType: 'STRING',
          inputType: 'DIRECTORY_SERVICE_ATTRIBUTE_MAPPING',
        },
      ],
    })
    expect(
      output?.extensionAttributes.map((attribute: { dataType: string; inputType: string }) => [
        attribute.dataType,
        attribute.inputType,
      ])
    ).toEqual([
      ['DATE_TIME', 'TEXT'],
      ['STRING', 'LDAP'],
    ])
  })

  it('leaves script contents out unless asked, and caps them when asked', async () => {
    const tool = jamfTools.jamfListScriptsTool
    const reply = {
      totalCount: 1,
      results: [{ id: '1', name: 'Install', scriptContents: `TOKEN=${'x'.repeat(20_000)}` }],
    }
    expect((await outputOf(tool, reply))?.scripts[0]).not.toHaveProperty('scriptContents')
    const script = (await outputOf(tool, reply, { includeContents: true }))?.scripts[0]
    expect(script.scriptContents).toHaveLength(10_000)
    expect(script.scriptContentsTruncated).toBe(true)
  })

  it('reads a Classic policy, with every scope limit and exclusion, and without scripts or packages', async () => {
    const tool = jamfTools.jamfGetPolicyTool
    const output = await outputOf(tool, {
      policy: {
        general: {
          id: 9,
          name: 'Install Zoom',
          enabled: true,
          frequency: 'Once per computer',
          trigger_checkin: true,
          trigger_other: 'installZoom',
          category: { id: 2, name: 'Apps' },
        },
        scope: {
          all_computers: false,
          computer_groups: [{ computer_group: { id: 12, name: 'Pilot' } }],
          limit_to_users: { user_groups: [{ user_group: 'Teachers' }] },
          limitations: {
            users: [{ user: { name: 'alice' } }],
            user_groups: [{ user_group: { name: 'Faculty' } }],
            network_segments: [{ network_segment: { id: 3, name: 'Lab' } }],
          },
          exclusions: {
            computers: [{ computer: { id: 7, name: 'Kiosk' } }],
            users: [{ user: { name: 'guest' } }, { name: 'visitor' }],
          },
        },
        printers: [{ printer: { id: 1, name: 'Lobby' } }],
      },
    })
    expect(output?.policy).toMatchObject({
      id: 9,
      general: { triggers: { checkin: true, customEvent: 'installZoom' }, site: null },
      scope: {
        computerGroups: [{ id: 12, name: 'Pilot' }],
        limitToUserGroups: ['Teachers'],
        limitations: {
          users: [{ id: null, name: 'alice' }],
          userGroups: [{ id: null, name: 'Faculty' }],
          networkSegments: [{ id: 3, name: 'Lab' }],
        },
        exclusions: {
          computers: [{ id: 7, name: 'Kiosk' }],
          computerGroups: [],
          users: ['guest', 'visitor'],
        },
      },
      scripts: [],
      packages: [],
    })
    expect(output?.policy).not.toHaveProperty('printers')
  })

  it('refuses a policy scope it cannot read, rather than reporting it as empty', async () => {
    const tool = jamfTools.jamfGetPolicyTool
    const reply = {
      policy: { general: { id: 9 }, scope: { computer_groups: { computer_group: { id: 12 } } } },
    }
    await expect(outputOf(tool, reply)).rejects.toThrow('unexpected response')
  })
})

describe('Jamf unreadable responses', () => {
  it.each([
    [
      'patch titles with an entry that is not a record',
      jamfTools.jamfListPatchTitlesTool,
      ['Chrome'],
    ],
    [
      'patch log details whose actions are not a list',
      jamfTools.jamfGetPatchPolicyLogDetailsTool,
      [{ attemptNumber: 1, actions: 'install' }],
    ],
    [
      'a patch version whose apps to quit are not records',
      jamfTools.jamfGetPatchDefinitionsTool,
      { totalCount: 1, results: [{ version: '1.0', killApps: ['Chrome'] }] },
    ],
    ['a patch summary with none of its fields', jamfTools.jamfGetPatchSummaryTool, {}],
    [
      'a policy whose scope is not a record',
      jamfTools.jamfGetPolicyTool,
      { policy: { general: { id: 9 }, scope: 'all' } },
    ],
    [
      'a policy wrapper that is not a record',
      jamfTools.jamfGetPolicyTool,
      { policy: 'Install Zoom' },
    ],
    [
      'a policy without its general section',
      jamfTools.jamfGetPolicyTool,
      { policy: { scope: {} } },
    ],
    [
      'a policy target that names nothing',
      jamfTools.jamfGetPolicyTool,
      {
        policy: {
          general: { id: 9 },
          scope: { computer_groups: [{ computer_group: { smart: true } }] },
        },
      },
    ],
    [
      'OS updates that are not version strings',
      jamfTools.jamfGetAvailableOsUpdatesTool,
      { availableUpdates: { macOS: [15] } },
    ],
    [
      'pop-up choices that are not all text',
      jamfTools.jamfListExtensionAttributesTool,
      { totalCount: 1, results: [{ id: '1', popupMenuChoices: ['Red', 2] }] },
    ],
  ])('refuses %s, rather than reporting nulls or nothing', async (_case, tool, body) => {
    await expect(outputOf(tool, body)).rejects.toThrow('unexpected response')
  })
})
