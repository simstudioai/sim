import { createSerializer, parseAsStringLiteral } from 'nuqs/server'

const SSO_SETTINGS_TABS = ['sign-in', 'domains', 'provisioning'] as const

/** The SSO page's tab. The open provider is its `provider` sub-view (`useSettingsSubview`). */
export const ssoSettingsParsers = {
  tab: parseAsStringLiteral(SSO_SETTINGS_TABS).withDefault('sign-in'),
}

export const ssoSettingsUrlKeys = { history: 'push', clearOnDefault: true } as const

export const serializeSsoSettings = createSerializer(ssoSettingsParsers)
