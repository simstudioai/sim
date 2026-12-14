import { isTruthyEnv } from '@sim/utils/coerce'
import { fetchAppConfigProfile } from '@/lib/core/config/appconfig'
import type { AppConfigGateContext, AppConfigGateRule } from '@/lib/core/config/appconfig-rules'
import { matchesRule, parseGateConfig } from '@/lib/core/config/appconfig-rules'
import { env } from '@/lib/core/config/env'
import { isAppConfigEnabled } from '@/lib/core/config/env-flags'

/**
 * Name of the AppConfig configuration profile holding the gated feature flags.
 * Cross-repo contract: must match the `CfnConfigurationProfile` name created by
 * the infra stack.
 */
const FEATURE_FLAGS_PROFILE = 'feature-flags'

/**
 * A single flag's gating rule. A flag is ON for a context when ANY clause matches:
 * the global `enabled` default, the workspace/org/user allowlists, or
 * `adminEnabled` for platform admins. An absent clause never matches. Shape shared with the other
 * AppConfig gating documents via {@link AppConfigGateRule}.
 */
type FeatureFlagRule = AppConfigGateRule

export type FeatureFlagsConfig = Record<string, FeatureFlagRule>

/**
 * Per-request evaluation context. Pass only the ids you have — a missing id skips
 * its clause. Admin status is resolved internally from `userId`; `isAdmin` is an
 * optional fast-path override for callers that already know it (e.g. admin routes).
 */
export type FeatureFlagContext = AppConfigGateContext

/**
 * The single definition of a feature flag. Everything about a flag lives in one
 * place: its name (the registry key), a human-readable `description`, and the
 * optional `fallback` secret consulted when AppConfig is not the source of truth.
 * A null fallback keeps the flag off outside AppConfig.
 *
 * Gating by workspace/org/user/admin is deliberately NOT part of a definition — it lives only
 * in the hosted AppConfig document, so no environment can grant access from a code
 * literal.
 */
interface FeatureFlagDefinition {
  /**
   * Why the flag exists, and the only reasons one may (docs/platform-brief.md L53–64): `access`
   * withholds a feature most organizations do not have yet; `rollout` holds a change until every
   * pod runs it, or is the kill switch that rolls one back; `approval` waits on a provider's
   * review (Slack, Google, Zoom) and serves only internal use until it lands. Anything else is a
   * setting or a product decision, not a flag.
   */
  gate: 'access' | 'rollout' | 'approval'
  description: string
  /** Null means AppConfig-only; otherwise a truthy env/secret enables the fallback. */
  fallback: keyof typeof env | null
}

/** The single registry of known flags. To add a flag, add one entry here. */
const FEATURE_FLAGS = {
  dashboards: {
    gate: 'access',
    description:
      'Enable dashboard resources, rendering, analytics, and Mothership authoring. Supports global and organization rollout; disabled by default.',
    fallback: 'DASHBOARDS',
  },
  'workflow-tests': {
    gate: 'access',
    description:
      'Enable workflow tests: the workspace Tests page, tests/<name>.test.js files, and the Sim tests tool. Supports global and organization rollout; disabled by default.',
    fallback: 'WORKFLOW_TESTS',
  },
  changelog: {
    gate: 'access',
    description:
      'Enable the workspace Changelog: the Changelog page, changelog/<id>.md release bodies, and the Sim changelog tool. Supports global and organization rollout; disabled by default.',
    fallback: 'CHANGELOG',
  },
  'sim-links': {
    gate: 'access',
    description:
      'Enable organization links: the Links page and sim/<name> and go/<name> redirects. Supports organization rollout; disabled by default.',
    fallback: 'SIM_LINKS',
  },
  'pause-personal-organizations': {
    gate: 'rollout',
    description:
      'Stop creating personal organizations (at signup, in the product shell, on leaving a team, and through the backfill) and placing new personal workspaces in them. Turned on only to roll the release back, before running scripts/revert-personal-organizations.ts; off by default.',
    fallback: 'PAUSE_PERSONAL_ORGANIZATIONS',
  },
  people: {
    gate: 'access',
    description:
      'Enable the organization People directory, org chart, profile imports, and directory sync. Supports organization rollout; disabled by default.',
    fallback: 'PEOPLE',
  },
  meetings: {
    gate: 'access',
    description:
      'Enable meeting notes: the Meetings page, recording in Sim Desktop, and meetings in Search. ' +
      'Supports organization rollout; disabled by default.',
    fallback: 'MEETINGS',
  },
  'meetings-included': {
    gate: 'access',
    description:
      'Include meeting notes in an organization’s plan: its usage is recorded at no cost and never ' +
      'counts against, or is stopped by, a usage limit. Organization targeting only; AppConfig-only.',
    fallback: null,
  },
  'mothership-model-selector': {
    gate: 'rollout',
    description:
      'Show the Mothership model selector, model-specific effort levels, and Fast for supported ' +
      'models. Global on/off only; disabled uses Astra with simplified effort labels.',
    fallback: 'MSHIP_MODEL_SELECTOR',
  },
  'agent-memory-history': {
    gate: 'rollout',
    description:
      'Capture durable Workflow Agent tool history and continue existing retries. Supports workspace rollout targeting; version-aware memory storage remains active when capture is disabled.',
    fallback: 'AGENT_MEMORY_HISTORY',
  },
  'zoom-search': {
    gate: 'approval',
    description:
      'Enable Zoom Search setup, personal authorization and retrieval. Organization targeting only; disabled by default. Standard workflow Zoom OAuth is unchanged.',
    fallback: 'ZOOM_SEARCH',
  },
  'slack-search-shared-app': {
    gate: 'approval',
    description:
      'Enable the official shared Slack app for existing Search customers. Supports orgId ' +
      'targeting for setup, personal connections, and bot execution. Off-AppConfig falls back ' +
      'to SLACK_SEARCH_SHARED_APP.',
    fallback: 'SLACK_SEARCH_SHARED_APP',
  },
  'trigger-eu-region': {
    gate: 'rollout',
    description:
      'Route Trigger.dev runs to eu-central-1 instead of the default us-east-1. Global on/off ' +
      'only — resolved without user/org context at every task-trigger call site via ' +
      'resolveTriggerRegion, so the whole deployment switches regions together.',
    fallback: 'TRIGGER_EU_REGION',
  },
  projects: {
    gate: 'access',
    description:
      'Expose Projects and Project-scoped features, including files and memories. Global on/off only; ' +
      'workspace creation assigns Projects and lifecycle protections apply either way. ' +
      'Off-AppConfig falls back to PROJECTS.',
    fallback: 'PROJECTS',
  },
  'knowledge-member-access': {
    gate: 'access',
    description:
      'Organization Search (live) and the permission-aware workspace connector modes: members ' +
      '(per-member sync, which also requires the Credential Groups entitlement) and admin (source ACL ' +
      'mirroring, independent of managed identities). Organization Search UI, MCP, and ' +
      'search APIs require this flag and the Credential Groups entitlement for the canonical orgId; ' +
      'user/admin/workspace targeting cannot enable another organization. Workspace connector ' +
      'modes use workspaceId; workspace retrieval defaults may additionally use user/admin ' +
      'targeting. Off-AppConfig falls back to KNOWLEDGE_MEMBER_ACCESS.',
    fallback: 'KNOWLEDGE_MEMBER_ACCESS',
  },
  'isolated-vm-local-workers': {
    gate: 'rollout',
    description:
      'Kill switch: run JavaScript sandbox workers as local child processes even where ' +
      'IVM_REMOTE_WORKER_URL names a dedicated worker host. Global on/off only; off by default, ' +
      'so a configured host is used unless this is turned on. AppConfig-only: when AppConfig is ' +
      'unreachable the host stays in use.',
    fallback: null,
  },
  'organization-activity-rollup-reads': {
    gate: 'rollout',
    description:
      'Serve organization activity summaries and breakdowns from the hourly workflow activity ' +
      'rollup where it covers the window, with identical results. Supports organization rollout; ' +
      'off by default, which reads the source tables. Off-AppConfig falls back to ' +
      'ORGANIZATION_ACTIVITY_ROLLUP_READS.',
    fallback: 'ORGANIZATION_ACTIVITY_ROLLUP_READS',
  },
  'activity-rollup-maintenance': {
    gate: 'rollout',
    description:
      'Run the activity rollup pass on its cron: backfill and maintain workflow_activity_hourly. ' +
      'Global on/off only; off by default, which starts no pass. Off-AppConfig falls back to ' +
      'ACTIVITY_ROLLUP_MAINTENANCE.',
    fallback: 'ACTIVITY_ROLLUP_MAINTENANCE',
  },
  'mothership-abandoned-run-takeover-disabled': {
    gate: 'rollout',
    description:
      'Kill switch for Sim taking over Chat runs whose controller died (a deploy or a crash) and ' +
      're-running their interrupted tool. Global on/off only; on stops every takeover scan. ' +
      'Off by default, so takeovers run unless this is turned on.',
    fallback: null,
  },
  'sponsored-subscriptions': {
    gate: 'rollout',
    description:
      'Allow issuing sponsorships: the admin sponsored Team and Enterprise pilot issue, and ' +
      'sponsored subscription offers. Paid Enterprise offers are unaffected. Global on/off only; ' +
      'off by default. Keep it off on prod until the previous release has fully drained: that ' +
      'release treats a sponsored Team as a paid Team. Remove in SIM-941. Off-AppConfig falls ' +
      'back to SPONSORED_SUBSCRIPTIONS.',
    fallback: 'SPONSORED_SUBSCRIPTIONS',
  },
} satisfies Record<string, FeatureFlagDefinition>

/**
 * The closed set of known feature flags. Derived from the registry, so a flag
 * cannot exist — or be checked — without a definition (and its explicit fallback policy).
 */
export type FeatureFlagName = keyof typeof FEATURE_FLAGS

/** Build the fallback document from each flag's secret. Truthy secret ⇒ enabled. */
function fallbackFlags(): FeatureFlagsConfig {
  const flags: FeatureFlagsConfig = {}
  for (const [name, def] of Object.entries(FEATURE_FLAGS) as Array<
    [string, FeatureFlagDefinition]
  >) {
    flags[name] = { enabled: def.fallback !== null && isTruthyEnv(env[def.fallback]) }
  }
  return flags
}

/**
 * Resolve platform-admin status lazily. Dynamically imported so the DB-backed
 * helper (and `@sim/db`) stay out of this config module's load graph for callers
 * that never reach an admin-gated flag.
 */
async function resolveAdmin(userId: string): Promise<boolean> {
  const { isPlatformAdmin } = await import('@/lib/permissions/super-user')
  return isPlatformAdmin(userId)
}

/**
 * The admin clause is resolved last and lazily: a global/userId/orgId/workspaceId
 * match short-circuits before any DB read, a rule without `adminEnabled` never queries,
 * and a missing `userId` resolves to `false` without a query.
 */
async function evaluate(
  rule: FeatureFlagRule | undefined,
  ctx: FeatureFlagContext
): Promise<boolean> {
  if (!rule) return false
  if (matchesRule(rule, ctx, false)) return true
  if (rule.adminEnabled) {
    const admin = ctx.isAdmin ?? (ctx.userId ? await resolveAdmin(ctx.userId) : false)
    if (admin) return true
  }
  return false
}

/**
 * Resolve the full flag document. Reads from AWS AppConfig on hosted deployments
 * (cached, ~30s TTL, never blocks after the first fetch), otherwise derives each
 * flag's on/off state from its registered fallback secret ({@link fallbackFlags}).
 */
export async function getFeatureFlags(): Promise<FeatureFlagsConfig> {
  return (await readFeatureFlags()) ?? fallbackFlags()
}

/** The flag document, or null where AppConfig is the source of truth and has never been read. */
async function readFeatureFlags(): Promise<FeatureFlagsConfig | null> {
  if (!isAppConfigEnabled) return fallbackFlags()

  return await fetchAppConfigProfile(
    {
      application: env.APPCONFIG_APPLICATION as string,
      environment: env.APPCONFIG_ENVIRONMENT as string,
      profile: FEATURE_FLAGS_PROFILE,
    },
    parseGateConfig,
    { shareWithTriggerRuns: true }
  )
}

/** Resolve a single flag for a context. Admin status is resolved internally from `userId`. */
export async function isFeatureEnabled(
  flag: FeatureFlagName,
  ctx: FeatureFlagContext = {}
): Promise<boolean> {
  const flags = await getFeatureFlags()
  return evaluate(flags[flag], ctx)
}

/**
 * A flag for a decision that must not be made on a guess: null when the document could not be
 * read, where {@link isFeatureEnabled} would answer from the fallback.
 */
export async function isFeatureKnownEnabled(
  flag: FeatureFlagName,
  ctx: FeatureFlagContext = {}
): Promise<boolean | null> {
  const flags = await readFeatureFlags()
  return flags && evaluate(flags[flag], ctx)
}
