#!/usr/bin/env bun
/**
 * Fails when a tool declares a required parameter nothing can fill.
 *
 * `visibility: 'hidden'` means "not shown to user or LLM" (`tools/types.ts`), so
 * a hidden parameter has no caller. Something else has to supply it, and only
 * two mechanisms do: OAuth credential resolution, which assigns the fields in
 * {@link RESOLVER_GUARANTEED} once a credential is bound, or the fields a tool declares in `authoritativeParams`, and hosted-key
 * injection, which assigns `hosting.apiKeyParam`. A required hidden parameter
 * outside both is unreachable by every caller except the block that happens to
 * construct it during serialization.
 *
 * The failure this exists to prevent is silent. `createUserToolSchema` omits
 * hidden parameters, so an agent is never told to send one; a tool that also
 * omits its `oauth` declaration is never asked for a credential either; and
 * `validateRequiredParametersAfterMerge` only validates `user-or-llm`, so
 * nothing rejects the call. The request is built with `undefined` in place of
 * the value and the provider answers a 401 that names nothing — which is how
 * 117 parameters across four integrations reached production broken for every
 * direct caller (Copilot's `call_integration_tool` and `POST
 * /api/v2/tools/{toolId}/execute`) while working inside a workflow.
 *
 * The fix is one of three, decided by what actually supplies the value:
 *
 *   - the user types it into a block field  ->  `visibility: 'user-only'`
 *     (`mailchimp.apiKey`, `zendesk.apiToken`). This does not widen what the
 *     model sees: `createLLMToolSchema` skips `user-only` and `hidden` alike.
 *     It only lets a caller send it, and lets `{{VAR}}` references resolve.
 *   - a bound OAuth credential supplies it  ->  declare `oauth` on the tool
 *     (`pipedrive`, `wealthbox`, whose `accessToken: 'hidden'` was already
 *     right; the missing declaration was the bug).
 *   - a block composes it from sibling fields  ->  publish the composed shape as
 *     `visibility: 'user-or-llm'` (`calcom_create_booking.attendee`). The block
 *     keeps composing it — `tools.config.params` runs before execution, so the
 *     merge validation still sees a value — and a direct caller sends the object
 *     itself.
 *
 * Choosing `user-only` carries an obligation: `check-block-registry.ts` requires
 * every required `user-only` parameter to have a subBlock whose `id` or
 * `canonicalParamId` equals the parameter id, because the serializer resolves it
 * by direct lookup. A block whose canonical key differs has to be aligned on the
 * parameter id — safe to do, because canonical ids are config-derived rather
 * than stored, and `backfillCanonicalModes` re-derives a renamed pair's mode
 * from whichever value is populated.
 *
 * There is deliberately no allowlist. All three answers leave the parameter
 * reachable, so a parameter needing an exemption is one no caller can supply —
 * exactly what this audit exists to reject.
 *
 * Four registry rules ride along: a hosted tool may not report its own `cost`
 * output, any other tool that declares one must mark it for billing, a fixed-verb
 * external tool may not declare a `method` param that the transport would send
 * as the HTTP verb, and a tool that takes a saved credential must declare the
 * provider it binds.
 *
 * Usage:
 *   bun run scripts/check-tool-param-reachability.ts
 */
import {
  getServiceConfigByProviderId,
  getServiceConfigByServiceId,
} from '../apps/sim/lib/oauth/utils'
import { tools } from '../apps/sim/tools/registry'
import { isInternalToolConfig, type ToolConfig } from '../apps/sim/tools/types'

/**
 * The one parameter credential resolution assigns unconditionally.
 *
 * `executeToolImplementation` writes `contextParams.accessToken = data.accessToken`
 * with no guard, so an OAuth tool's hidden `accessToken` is filled whenever a
 * credential resolves at all. Nothing else is: every other token-response field
 * is assigned under `if (data.X)`, present on some providers' credentials and
 * absent on others.
 */
const RESOLVER_GUARANTEED = 'accessToken'

/**
 * Token-response fields a tool may declare its credential supplies.
 *
 * These are assigned conditionally — `idToken`, `instanceUrl`, `apiDomain`,
 * `cloudId`, `domain`, `realmId`, `authStyle` under `if (data.X)`, and
 * `credentialType` additionally only when listed here. Whether a given credential carries one
 * is a fact about the provider, not the resolver, and the resolver cannot
 * vouch for it. The tool can: `oauth.authoritativeParams` is the declaration
 * that the token response supplies the named field, so a required hidden
 * parameter in this set is exempt only when its tool lists it there. A tool
 * that hides one without declaring it is asserting a filler the resolver may
 * never run — the exact shape this audit exists to reject.
 *
 * Kept in step with the assignments in `apps/sim/tools/index.ts` and the
 * `authoritativeParams` union in `tools/types.ts`.
 */
const TOKEN_RESPONSE_FIELDS = new Set([
  'credentialType',
  'idToken',
  'instanceUrl',
  'apiDomain',
  'cloudId',
  'domain',
  'providerWorkspaceId',
  'realmId',
  'quickBooksEnvironment',
  'authStyle',
])

interface Finding {
  toolId: string
  param: string
  reason: string
}

/**
 * A hosted tool must not declare its own `cost` output.
 *
 * Direct execution (`POST /api/v2/tools/{toolId}/execute`) bills hosted-key
 * spend by reading `output.cost` on a tool with `hosting` — because on such a
 * tool that field has exactly one writer, `applyHostedKeyCostToResult`, which
 * runs only when the registry actually used Sim's key on a successful call. A
 * BYOK call leaves it absent and so is not billed. A hosted tool that also
 * reported its own cost there would break that reading: its self-reported
 * number would bill as Sim's spend on a BYOK call or a caller-keyed call. A tool
 * without `hosting` marks its cost for billing instead: {@link findCostsNobodyBills}.
 */
function findHostedToolsReportingCost(): string[] {
  return Object.entries(tools as Record<string, ToolConfig>)
    .filter(
      ([, config]) => config.hosting && config.outputs && Object.hasOwn(config.outputs, 'cost')
    )
    .map(([toolId]) => toolId)
    .sort()
}

/**
 * A tool without `hosting` that declares an object `cost` output must set `callerBillsCost`.
 *
 * Its own handler spends Sim's money. A workflow run bills that through its execution ledger, but a
 * direct call has none, so an unmarked tool runs free there. Provider fields named `cost` are
 * strings or numbers, not the `{ total }` breakdown Sim's own handlers report. A tool that reports a
 * cost without declaring it is not caught here.
 *
 * Throws when no tool declares such a cost, because the rule would then be checking nothing.
 */
export function findCostsNobodyBills(registry: Record<string, ToolConfig>): string[] {
  const reporters = Object.entries(registry).filter(
    ([, config]) => !config.hosting && config.outputs?.cost?.type === 'object'
  )
  if (reporters.length === 0) {
    throw new Error("No tool without hosting declares an object 'cost' output: nothing to check")
  }
  return reporters
    .filter(([, config]) => !config.callerBillsCost)
    .map(([toolId]) => toolId)
    .sort()
}

/**
 * An external tool with a fixed HTTP verb must not declare a `method` param.
 *
 * `formatToolRequest` (`tools/request-transport.ts`) sends `params.method || request.method`
 * whenever `request.method` is not a function, so a provider field named `method` (an S3
 * presign operation, a payment method) silently replaces the verb. A tool whose verb really
 * comes from that param reads it in a `request.method` function, which this rule allows.
 */
function findVerbOverridingParams(): string[] {
  return Object.entries(tools)
    .filter(
      ([, config]) =>
        !isInternalToolConfig(config) &&
        typeof config.request.method !== 'function' &&
        Object.hasOwn(config.params ?? {}, 'method')
    )
    .map(([toolId]) => toolId)
    .sort()
}

/** Params the executor resolves into a token before the tool runs. */
const CREDENTIAL_PARAM_IDS = ['credential', 'oauthCredential'] as const

/**
 * A tool that takes a saved credential must declare the provider it binds.
 *
 * The executor resolves a `credential`/`oauthCredential` param into a token for
 * any tool, but `resolveCredentialToken` (`lib/oauth/token-resolution.ts`)
 * fails closed unless the tool's `oauth` policy is `required` and its
 * `provider` resolves to a service — so a tool without one rejects every
 * credential at run time ("The selected credential does not belong to this
 * tool provider"). Service-account-only integrations declare it too, with
 * `credentialKind: 'service-account'`.
 */
function findUnboundCredentialTools(): string[] {
  const offenders: string[] = []
  for (const [toolId, config] of Object.entries(tools as Record<string, ToolConfig>)) {
    if (!CREDENTIAL_PARAM_IDS.some((paramId) => config.params?.[paramId] != null)) continue
    const provider = config.oauth?.required ? config.oauth.provider : undefined
    if (!provider) {
      offenders.push(`${toolId} — takes a credential but declares no required oauth policy`)
    } else if (!getServiceConfigByServiceId(provider) && !getServiceConfigByProviderId(provider)) {
      offenders.push(`${toolId} — oauth.provider '${provider}' matches no OAuth service`)
    }
  }
  return offenders.sort()
}

function findUnreachableParams(): Finding[] {
  const findings: Finding[] = []

  for (const [toolId, config] of Object.entries(tools as Record<string, ToolConfig>)) {
    /**
     * Only unconditional hosting is a guarantee. A `hosting.enabled` predicate
     * can decline for a given parameter combination, and this audit has no
     * params to evaluate it against — so a conditionally-hosted key is treated
     * as unfilled, which is the answer that fails closed.
     */
    const hostedKeyParam = config.hosting?.enabled ? undefined : config.hosting?.apiKeyParam

    for (const [param, declaration] of Object.entries(config.params ?? {})) {
      if (!declaration || declaration.visibility !== 'hidden' || !declaration.required) continue
      if (config.oauth && param === RESOLVER_GUARANTEED) continue
      if (
        config.oauth &&
        TOKEN_RESPONSE_FIELDS.has(param) &&
        (config.oauth.authoritativeParams as readonly string[] | undefined)?.includes(param)
      ) {
        continue
      }
      if (hostedKeyParam && param === hostedKeyParam) continue

      findings.push({
        toolId,
        param,
        reason: config.oauth
          ? TOKEN_RESPONSE_FIELDS.has(param)
            ? `declares oauth (${config.oauth.provider}) but not \`authoritativeParams: ['${param}']\`, and the resolver assigns '${param}' only when the credential carries it`
            : `declares oauth (${config.oauth.provider}), which does not supply '${param}'`
          : config.hosting?.enabled
            ? `hosting is conditional, so it is not a guarantee for '${param}'`
            : config.hosting
              ? `hosting supplies '${config.hosting.apiKeyParam}', not '${param}'`
              : 'declares neither oauth nor hosting',
      })
    }
  }

  return findings.sort((a, b) => a.toolId.localeCompare(b.toolId) || a.param.localeCompare(b.param))
}

function main(): void {
  const findings = findUnreachableParams()
  const toolCount = Object.keys(tools).length
  const costReporters = findHostedToolsReportingCost()

  if (costReporters.length > 0) {
    console.error('Tool parameter reachability audit failed:\n')
    for (const toolId of costReporters) {
      console.error(
        `  ${toolId} — declares hosting AND a 'cost' output; direct execution reads output.cost on a hosted tool as "Sim's key paid", so a self-reported cost would bill BYOK and caller-keyed calls`
      )
    }
    process.exit(1)
  }

  const unbilledCosts = findCostsNobodyBills(tools as Record<string, ToolConfig>)
  if (unbilledCosts.length > 0) {
    console.error('Tool parameter reachability audit failed:\n')
    for (const toolId of unbilledCosts) {
      console.error(
        `  ${toolId} — declares a 'cost' output but not callerBillsCost, so a direct API call to it runs unbilled`
      )
    }
    process.exit(1)
  }

  const verbOverriders = findVerbOverridingParams()
  if (verbOverriders.length > 0) {
    console.error('Tool parameter reachability audit failed:\n')
    for (const toolId of verbOverriders) {
      console.error(
        `  ${toolId} — declares a 'method' param on a fixed-verb request; the transport sends params.method as the HTTP verb. Rename the param, or read it in a request.method function`
      )
    }
    process.exit(1)
  }

  const unboundCredentialTools = findUnboundCredentialTools()
  if (unboundCredentialTools.length > 0) {
    console.error('Tool parameter reachability audit failed:\n')
    for (const offender of unboundCredentialTools) console.error(`  ${offender}`)
    console.error(
      "\nDeclare oauth: { required: true, provider: '<service id>' } on each tool, adding credentialKind: 'service-account' for service-account-only integrations."
    )
    process.exit(1)
  }

  if (findings.length === 0) {
    console.log(
      `✓ tool parameter reachability: all ${toolCount} tools supply every required hidden parameter through oauth, hosting, or a published shape`
    )
    return
  }

  console.error('Tool parameter reachability audit failed:\n')
  for (const { toolId, param, reason } of findings) {
    console.error(`  ${toolId} — required hidden parameter '${param}': ${reason}`)
  }
  console.error(
    [
      '',
      'A required hidden parameter has no caller. Supply it by declaration, not by hoping:',
      "  - the user types it into a block field  ->  visibility: 'user-only'",
      '  - a bound OAuth credential supplies it  ->  declare oauth on the tool',
      "  - Sim's hosted key supplies it          ->  declare hosting with this apiKeyParam",
      "  - a block composes it from siblings     ->  publish the shape as 'user-or-llm'",
      '',
      'Leaving it hidden means every direct caller sends undefined and reads an',
      'upstream 401 that names nothing, while the block path keeps working — so the',
      'break is invisible until someone calls the tool outside a workflow.',
    ].join('\n')
  )
  process.exit(1)
}

if (import.meta.main) main()
