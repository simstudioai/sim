import { parseAsStringLiteral } from 'nuqs/server'

/** Data retention's sub-view keys (`useSettingsSubview`): the open policy and the new-policy form. */
export const retentionPolicyIdParam = { key: 'policy' } as const
export const retentionPolicyCreateParam = { key: 'create-policy' } as const

/** Null means there is no OAuth completion notice to show. */
export const slackSetupResultParam = {
  key: 'slackSetup',
  parser: parseAsStringLiteral(['complete']).withOptions({ history: 'replace' }),
} as const
