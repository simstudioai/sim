import { describe, expect, it } from 'vitest'
import * as jamfTools from '@/tools/jamf'
import { jamfGroupMembersXml, jamfUrl, readJamfRecord } from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

const INSTANCE = 'https://acme.jamfcloud.com'

const params = {
  accessToken: 'token',
  instanceUrl: INSTANCE,
  computerId: '7',
  mobileDeviceId: '7',
  deviceId: '7',
  managementId: '9932fad3-29e9-4b71-bc7c-77dcefce819d',
  patchPolicyId: '3',
}

describe('Jamf computer lock', () => {
  it('refuses to lock a Mac without a PIN someone knows', () => {
    const body = jamfTools.jamfLockDeviceTool.request.body as (input: unknown) => unknown
    expect(() => body({ ...params, deviceKind: 'computer' })).toThrow('unlock PIN')
    expect(() =>
      body({ ...params, deviceKind: 'computer', unlockPassword: '123456' })
    ).not.toThrow()
  })

  it('refuses a PIN for a mobile device rather than dropping it, since it may be a Mac', () => {
    const body = jamfTools.jamfLockDeviceTool.request.body as (input: unknown) => unknown
    expect(() => body({ ...params, deviceKind: 'mobile', unlockPassword: '123456' })).toThrow(
      'only for a computer'
    )
    expect(() => body({ ...params, deviceKind: 'mobile' })).not.toThrow()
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
    const ids: number[] = (output?.matchingComputers ?? []).map(
      (computer: { id: number }) => computer.id
    )
    const unparsed: (string | null)[] | undefined = output?.unparsedVersions?.map(
      (entry: { version: string | null }) => entry.version
    )
    return { ids, unparsed }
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

  it('reads an app with no version list as having no versions', async () => {
    const output = await outputOf(
      tool,
      { computer_applications: { unique_computers: { computer: [computer(1)] } } },
      { applicationName: 'App.app' }
    )
    expect(output?.versions).toEqual([])
    expect(output?.uniqueComputers).toHaveLength(1)
  })

  it('caps every list of Macs, and leaves per-version lists out with a below version', async () => {
    const many = Array.from({ length: 501 }, (_, index) => computer(index + 1))
    const wide = {
      computer_applications: {
        versions: { version: [{ number: '1.0', computers: many }] },
        unique_computers: { computer: many },
      },
    }
    const all = await outputOf(tool, wide, { applicationName: 'App.app' })
    expect(all?.uniqueComputers).toHaveLength(500)
    expect(all?.versions[0]).toMatchObject({ computerCount: 501 })
    expect(all?.versions[0].computers).toHaveLength(500)
    expect(all?.truncated).toBe(true)
    const below = await outputOf(tool, wide, { applicationName: 'App.app', belowVersion: '2' })
    expect(below?.versions[0]).not.toHaveProperty('computers')
    expect(below?.matchingComputers).toHaveLength(500)
    const few = await outputOf(tool, reply, { applicationName: 'App.app' })
    expect(few?.truncated).toBe(false)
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

  it('reads one version sent without its list, a numeric version, and lists one without a number apart', async () => {
    const read = (versions: unknown) =>
      outputOf(
        tool,
        { computer_applications: { versions } },
        { applicationName: 'App.app', belowVersion: '10' }
      )
    expect(
      (await read({ version: { number: '9.9', computers: [computer(1)] } }))?.matchingComputers
    ).toEqual([expect.objectContaining({ id: 1 })])
    const output = await read({
      version: [
        { number: 9, computers: [computer(1)] },
        { computers: [computer(2)] },
        { number: null, computers: [computer(3)] },
      ],
    })
    expect(output?.versions.map((version: { number: unknown }) => version.number)).toEqual([
      '9',
      null,
      null,
    ])
    expect(output?.matchingComputers.map((mac: { id: number }) => mac.id)).toEqual([1])
    expect(output?.unparsedVersions).toEqual([
      { version: null, computerCount: 1 },
      { version: null, computerCount: 1 },
    ])
  })

  it.each([
    ['a version wrapper that is not a record', { version: [{ version: '9.9' }] }],
    ['a version with neither a number nor Macs', { version: [{ name: '9.9' }] }],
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
    [{ applicationName: '..' }, 'cannot be . or ..'],
    [{ applicationName: '.' }, 'cannot be . or ..'],
    [{ version: '..' }, 'cannot be . or ..'],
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

describe.each([
  { tool: jamfTools.jamfUpdateComputerGroupMembersTool, path: 'computergroups' },
  { tool: jamfTools.jamfUpdateMobileDeviceGroupMembersTool, path: 'mobiledevicegroups' },
])('Jamf group allowlist on $tool.id', ({ tool, path }) => {
  const write = { groupId: '12', membershipAction: 'add', deviceIds: '7' }

  it('changes a group only when a person listed it', () => {
    expect(urlFor(tool, { ...write, allowedGroupIds: '15, 12' }).pathname).toBe(
      `/JSSResource/${path}/id/12`
    )
    expect(() => urlFor(tool, { ...write, allowedGroupIds: '15' })).toThrow(
      'not in Allowed Group IDs'
    )
    expect(() => urlFor(tool, { ...write, allowedGroupIds: '15,x' })).toThrow(
      'Each allowed group ID'
    )
  })

  it('refuses a list of only separators rather than reading it as blank', () => {
    expect(() => urlFor(tool, { ...write, allowedGroupIds: ' , ,' })).toThrow(
      'contains no group IDs'
    )
  })

  it('leaves every group open when no list was set, as saved workflows expect', () => {
    for (const allowedGroupIds of [undefined, '', '  ']) {
      expect(urlFor(tool, { ...write, allowedGroupIds }).pathname).toBe(
        `/JSSResource/${path}/id/12`
      )
    }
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

  it('filters patch policy logs on one Mac, by its numeric ID', () => {
    const tool = jamfTools.jamfGetPatchPolicyLogsTool
    expect(urlFor(tool, { computerId: '7' }).searchParams.get('filter')).toBe('deviceId=="7"')
    expect(urlFor(tool, { computerId: '' }).searchParams.has('filter')).toBe(false)
    expect(() => urlFor(tool, { computerId: '7";x' })).toThrow('Computer ID')
  })
})

describe('Jamf reference reads', () => {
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

  it.each([
    ['wrapped', [{ user_group: 'Teachers' }, { user_group: { name: 'Staff' } }]],
    ['bare', ['Teachers', 'Staff']],
    ['held under its key', { user_group: ['Teachers', 'Staff'] }],
  ])('reads scope users and groups that carry only a name, %s', async (_case, userGroups) => {
    const output = await outputOf(jamfTools.jamfGetPolicyTool, {
      policy: {
        general: { id: 9 },
        scope: {
          limit_to_users: { user_groups: userGroups },
          limitations: { users: [{ user: { name: 'alice' } }] },
          exclusions: { users: [{ user: { name: 'guest' } }, { name: 'visitor' }] },
        },
      },
    })
    expect(output?.policy.scope).toMatchObject({
      limitToUserGroups: ['Teachers', 'Staff'],
      limitations: { users: [{ id: null, name: 'alice' }] },
      exclusions: { users: ['guest', 'visitor'] },
    })
  })

  it('reads one user group sent as text under its key', async () => {
    const output = await outputOf(jamfTools.jamfGetPolicyTool, {
      policy: {
        general: { id: 9 },
        scope: { limit_to_users: { user_groups: { user_group: 'Teachers' } } },
      },
    })
    expect(output?.policy.scope.limitToUserGroups).toEqual(['Teachers'])
  })

  describe('lists in the shapes Jamf documents for a policy', () => {
    const reply = {
      policy: {
        general: { id: 9 },
        self_service: { self_service_categories: { category: { id: 3, name: 'Apps' } } },
        scripts: {
          size: 1,
          script: [{ id: 4, name: 'Clean up', priority: 'After', parameter4: 'API_KEY=secret' }],
        },
        package_configuration: {
          packages: [
            { size: 1, package: { id: 5, name: 'Zoom.pkg', action: 'Install' } },
            { size: 0 },
          ],
        },
      },
    }

    it('reads a counted script list, wrapped packages with a bare count, and a single Self Service category', async () => {
      const { policy } = (await outputOf(jamfTools.jamfGetPolicyTool, reply)) ?? {}
      expect(policy.scripts).toEqual([{ id: 4, name: 'Clean up', priority: 'After' }])
      expect(policy.packages).toEqual([{ id: 5, name: 'Zoom.pkg', action: 'Install' }])
      expect(policy.selfService.categories).toEqual([{ id: 3, name: 'Apps' }])
    })

    it('returns script parameter values only when a person turned them on', async () => {
      const { policy } = (await outputOf(jamfTools.jamfGetPolicyTool, reply, {
        includeScriptParameters: true,
      })) ?? { policy: null }
      expect(policy.scripts[0].parameters).toMatchObject({
        parameter4: 'API_KEY=secret',
        parameter5: null,
      })
    })
  })

  it('refuses a policy that is not a record, rather than reading the response root', async () => {
    await expect(
      outputOf(jamfTools.jamfGetPolicyTool, { policy: 'Install Zoom', general: { id: 9 } })
    ).rejects.toThrow('unexpected response')
  })

  it('refuses a policy scope it cannot read, rather than reporting it as empty', async () => {
    const tool = jamfTools.jamfGetPolicyTool
    const reply = { policy: { general: { id: 9 }, scope: { computer_groups: 'Pilot' } } }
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
    ['a patch summary with none of its fields', jamfTools.jamfGetPatchSummaryTool, {}],
    [
      'a policy whose scope is not a record',
      jamfTools.jamfGetPolicyTool,
      { policy: { general: { id: 9 }, scope: 'all' } },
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
      'an excluded user without a name',
      jamfTools.jamfGetPolicyTool,
      { policy: { general: { id: 9 }, scope: { exclusions: { users: [{ user: {} }] } } } },
    ],
    [
      'policy scripts held under an unknown key',
      jamfTools.jamfGetPolicyTool,
      { policy: { general: { id: 9 }, scripts: { size: 1, item: [{ id: 4 }] } } },
    ],
    [
      'OS updates that are not version strings',
      jamfTools.jamfGetAvailableOsUpdatesTool,
      { availableUpdates: { macOS: ['15.2'], iOS: [18] } },
    ],
  ])('refuses %s, rather than reporting nulls or nothing', async (_case, tool, body) => {
    await expect(outputOf(tool, body)).rejects.toThrow('unexpected response')
  })
})

describe('Jamf available OS updates', () => {
  it.each([
    ['missing', {}],
    ['not a record', { availableUpdates: ['15.2'] }],
  ])('refuses a response whose update list is %s', async (_case, body) => {
    await expect(outputOf(jamfTools.jamfGetAvailableOsUpdatesTool, body)).rejects.toThrow(
      'unexpected response'
    )
  })

  it('reads a platform Jamf leaves out as none', async () => {
    const output = await outputOf(jamfTools.jamfGetAvailableOsUpdatesTool, {
      availableUpdates: { macOS: ['15.2'] },
    })
    expect(output).toMatchObject({ macOSVersions: ['15.2'], tvOSVersions: [] })
  })
})
