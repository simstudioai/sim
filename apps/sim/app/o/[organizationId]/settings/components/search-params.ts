import { parseAsStringLiteral } from 'nuqs/server'
import { PII_STAGES } from '@/lib/guardrails/pii-entities'

/** Data retention's sub-view keys (`useSettingsSubview`): the open policy and the new-policy form. */
export const retentionPolicyIdParam = { key: 'policy' } as const
export const retentionPolicyCreateParam = { key: 'create-policy' } as const

/**
 * The redaction-stage tab inside an open retention policy, so a shared `policy` link lands on
 * the same stage. Null means the policy's first stage with redaction set (the policy decides).
 * Tab view-state: no back-stack churn.
 */
export const retentionStageParam = {
  key: 'retention-stage',
  parser: parseAsStringLiteral(PII_STAGES).withOptions({ history: 'replace' }),
} as const

/** Null means there is no OAuth completion notice to show. */
export const slackSetupResultParam = {
  key: 'slackSetup',
  parser: parseAsStringLiteral(['complete']).withOptions({ history: 'replace' }),
} as const
