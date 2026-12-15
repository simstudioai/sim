import { describe, expect, it } from 'vitest'
import { redactErrorData } from '@/tools/error-extractors'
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

  it('drops the HTML page the Classic API answers errors with', () => {
    expect(
      redactErrorData({ status: 409, data: '<html>Conflict</html>' }, 'jamf-errors')
    ).toBeUndefined()
  })
})
