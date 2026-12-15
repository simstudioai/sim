import { describe, expect, it } from 'vitest'
import { getSettingsTool } from '@/tools/google_groups/get_settings'
import { updateSettingsTool } from '@/tools/google_groups/update_settings'

/**
 * Sim never requests apps.groups.settings for a signed-in Google Groups account, so a settings
 * call made with one must stop with the service-account instruction instead of reaching Google
 * and coming back as a 403 that tells the user to reconnect.
 */
describe.each([
  ['Get Settings', getSettingsTool],
  ['Update Settings', updateSettingsTool],
])('%s credential check', (action, tool) => {
  const buildUrl = (credentialType?: string) => {
    const { url } = tool.request
    if (typeof url !== 'function') throw new Error('expected a URL builder')
    return url({ accessToken: 'token', groupEmail: 'team@example.com', credentialType })
  }

  it.each(['oauth', 'managed_oauth'])('refuses a %s credential', (credentialType) => {
    expect(() => buildUrl(credentialType)).toThrow(
      `${action} needs a Google service account with domain-wide delegation`
    )
  })

  it('sends a service account call to the Groups Settings API', () => {
    expect(buildUrl('service_account')).toBe(
      'https://www.googleapis.com/groups/v1/groups/team%40example.com?alt=json'
    )
  })
})
