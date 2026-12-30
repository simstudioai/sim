import { createSerializer, parseAsStringLiteral } from 'nuqs/server'

const SSO_SETTINGS_TABS = ['sign-in', 'domains', 'provisioning'] as const

/** The SSO page's sub-view keys (`useSettingsSubview`): the open provider and the new-provider form. */
export const ssoProviderIdParam = { key: 'provider' } as const
export const ssoProviderCreateParam = { key: 'createProvider' } as const

/** The SSO page's tab. */
export const ssoSettingsParsers = {
  tab: parseAsStringLiteral(SSO_SETTINGS_TABS).withDefault('sign-in'),
}

export const ssoSettingsUrlKeys = { history: 'push', clearOnDefault: true } as const

export const serializeSsoSettings = createSerializer(ssoSettingsParsers)
