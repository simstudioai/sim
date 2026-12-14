import { describe, expect, it } from 'vitest'
import { redactErrorData } from '@/tools/error-extractors'
import * as jamfTools from '@/tools/jamf'
import { jamfGroupMembersXml, jamfUrl, readJamfRecord } from '@/tools/jamf/utils'

const INSTANCE = 'https://acme.jamfcloud.com'

/** Params every disruptive tool accepts, so each call fails only on its confirmation. */
const params = {
  accessToken: 'token',
  instanceUrl: INSTANCE,
  computerId: '7',
  mobileDeviceId: '7',
  deviceId: '7',
  managementId: '9932fad3-29e9-4b71-bc7c-77dcefce819d',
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

describe('Jamf computer sections', () => {
  const sectionsOf = (sections?: string) => {
    const build = jamfTools.jamfGetComputerTool.request.url as (input: unknown) => string
    return new URL(build({ ...params, sections })).searchParams.getAll('section')
  }

  it('asks for a small set by default, and for more only when told to', () => {
    expect(sectionsOf()).toEqual(['GENERAL', 'HARDWARE', 'OPERATING_SYSTEM', 'USER_AND_LOCATION'])
    expect(sectionsOf('security, applications')).toEqual(['SECURITY', 'APPLICATIONS'])
  })

  it('names an unknown section and the ones it can use', () => {
    expect(() => sectionsOf('GENERAL,SALARY')).toThrow(/Unknown section "SALARY".*GENERAL/)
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

  it('returns extension attributes only when their section is asked for', async () => {
    const read = async (sections?: string) => {
      const record = {
        id: '7',
        general: { name: 'Mac', extensionAttributes: [{ name: 'Salary band' }] },
      }
      const result = await jamfTools.jamfGetComputerTool.transformResponse?.(
        Response.json(record),
        { ...params, sections }
      )
      return result?.output.computer
    }
    expect(await read()).toEqual({ id: '7', general: { name: 'Mac' } })
    expect(await read('general,extension_attributes')).toMatchObject({
      general: { extensionAttributes: [{ name: 'Salary band' }] },
    })
  })

  it('drops the HTML page the Classic API answers errors with', () => {
    expect(
      redactErrorData({ status: 409, data: '<html>Conflict</html>' }, 'jamf-errors')
    ).toBeUndefined()
  })
})
