import {
  type ModelObservation,
  observeProvider,
  RETIREMENT_PROVIDERS,
} from '@/lib/provider-models/retirement/sources'
import {
  getHostedModels,
  getModelSunsetStatus,
  getStaticProviderModels,
  PROVIDER_DEFINITIONS,
} from '@/providers/models'

/** A shutdown this close (or already past) needs the model marked retired before the date. */
const RETIRES_SOON_DAYS = 14
const DAY_MS = 24 * 60 * 60 * 1000
/** Every provider request stops here, so the route answers inside the scheduler's 60 seconds. */
const RUN_DEADLINE_MS = 45_000

/**
 * - `retired`: the provider no longer serves the model; mark it `deprecated` with a successor.
 * - `retires-soon`: its shutdown is within {@link RETIRES_SOON_DAYS} days or past; mark it
 *   `deprecated` with a successor on that date.
 * - `retirement-announced`: a later shutdown or a retiring lifecycle stage; mark it `legacy`.
 *   Once it is, the model is not reported again until it retires soon.
 */
type RetirementReason = 'retired' | 'retires-soon' | 'retirement-announced'

interface RetirementFinding {
  provider: string
  model: string
  reason: RetirementReason
  /** The shutdown date the provider announces, as `YYYY-MM-DD`. */
  retiresOn?: string
  /** What the provider answered: a status, code, or lifecycle stage. */
  evidence: string
  /** The successor the provider names, where it names one. */
  replacement?: string
}

/**
 * A provider (or one of its models) that could not be read today; never reported as retired.
 * `lasting` marks a cause that will not clear by itself, which blinds the check until fixed.
 */
interface UnreadSource {
  provider: string
  model?: string
  evidence: string
  lasting: boolean
}

interface RetirementCheckReport {
  /** Catalog models a provider answered about today. */
  checkedModels: number
  findings: RetirementFinding[]
  unread: UnreadSource[]
  /** What the scheduler forwards to on-call, or `null` when nothing needs a person. */
  alert: { subject: string; message: string } | null
}

function daysUntil(isoDate: string, now: Date): number {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return Math.round((Date.parse(isoDate) - today) / DAY_MS)
}

function findingFor(
  provider: string,
  model: string,
  observation: ModelObservation,
  now: Date
): RetirementFinding | null {
  if (observation.kind === 'gone') {
    return { provider, model, reason: 'retired', evidence: observation.evidence }
  }
  if (observation.kind !== 'served') return null
  const { retiresOn, stage, replacement } = observation
  if (!retiresOn && !stage) return null
  const announced = {
    provider,
    model,
    retiresOn,
    evidence: retiresOn ? `shutdown date ${retiresOn}` : `lifecycle stage ${stage}`,
    replacement,
  }
  if (retiresOn && daysUntil(retiresOn, now) <= RETIRES_SOON_DAYS) {
    return { ...announced, reason: 'retires-soon' }
  }
  if (getModelSunsetStatus(model) === 'legacy') return null
  return { ...announced, reason: 'retirement-announced' }
}

const ACTIONS: Record<RetirementReason, string> = {
  retired: 'no longer served, mark it deprecated with sunset.replacedBy',
  'retires-soon': 'mark it deprecated with sunset.replacedBy by that date',
  'retirement-announced': 'retirement announced, mark it legacy',
}

function describeFinding({ provider, model, reason, evidence, replacement }: RetirementFinding) {
  const providerName = PROVIDER_DEFINITIONS[provider]?.name ?? provider
  const successor = replacement ? `; ${providerName} names ${replacement} as its replacement` : ''
  return `- ${model} (${providerName}): ${evidence}; ${ACTIONS[reason]}${successor}`
}

function describeUnread({ provider, model, evidence }: UnreadSource): string {
  return `- ${model ? `${model} (${provider})` : provider}: ${evidence}`
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`

/**
 * The alert for on-call: models to mark in the catalog, and sources the check has gone blind to
 * (a refused key, a changed response), since those hide retirements until someone fixes them.
 * Passing failures are listed for context but never raise an alert on their own.
 */
function buildAlert(
  findings: RetirementFinding[],
  unread: UnreadSource[]
): RetirementCheckReport['alert'] {
  const blind = unread.filter((source) => source.lasting)
  if (findings.length === 0 && blind.length === 0) return null
  const sections: string[] = []
  if (findings.length > 0) {
    sections.push(
      [
        'The daily retired-model check found catalog models (apps/sim/providers/models.ts) that their provider has retired or scheduled for retirement:',
        ...findings.map(describeFinding),
      ].join('\n')
    )
  }
  if (blind.length > 0) {
    sections.push(
      ['The check cannot read these until the cause is fixed:', ...blind.map(describeUnread)].join(
        '\n'
      )
    )
  }
  const passing = unread.filter((source) => !source.lasting)
  if (passing.length > 0) {
    sections.push(['Not read today:', ...passing.map(describeUnread)].join('\n'))
  }
  const subject =
    findings.length > 0
      ? `${plural(findings.length, 'catalog model')} retired or retiring`
      : `Retired-model check cannot read ${plural(blind.length, 'source')}`
  return { subject, message: sections.join('\n\n') }
}

/**
 * Providers to read: every one serving hosted models, so a hosted provider the check has no way
 * to read shows up as unread, plus those it reads with another platform key (Mistral).
 */
function providersToCheck(): string[] {
  const hosted = new Set(getHostedModels().map((id) => id.toLowerCase()))
  return Object.keys(PROVIDER_DEFINITIONS).filter(
    (provider) =>
      RETIREMENT_PROVIDERS.includes(provider) ||
      getStaticProviderModels(provider).some((model) => hosted.has(model.id.toLowerCase()))
  )
}

/**
 * Compares the static model catalog with what each provider Sim holds a key for still serves: a
 * model list where the provider has one (with any shutdown date it announces), otherwise a
 * lookup or one-token request per model. Models already marked `deprecated` are never read. A
 * provider that cannot be read (an outage, a rate limit, a timeout) is listed in `unread`, never
 * as a retirement, and does not stop the others.
 */
export async function checkModelRetirements(): Promise<RetirementCheckReport> {
  const now = new Date()
  const deadline = AbortSignal.timeout(RUN_DEADLINE_MS)
  const providers = await Promise.all(
    providersToCheck().map(async (provider) => {
      const modelIds = getStaticProviderModels(provider)
        .filter((model) => model.sunset?.status !== 'deprecated')
        .map((model) => model.id)
      const observation = await observeProvider(provider, modelIds, deadline)
      return { provider, modelIds, observation }
    })
  )

  let checkedModels = 0
  const findings: RetirementFinding[] = []
  const unread: UnreadSource[] = []
  for (const { provider, modelIds, observation } of providers) {
    if (observation.kind === 'unread') {
      unread.push({ provider, evidence: observation.evidence, lasting: observation.lasting })
      continue
    }
    for (const [index, seen] of observation.models.entries()) {
      const model = modelIds[index]
      if (seen.kind === 'unread') {
        unread.push({ provider, model, evidence: seen.evidence, lasting: seen.lasting })
        continue
      }
      checkedModels++
      const finding = findingFor(provider, model, seen, now)
      if (finding) findings.push(finding)
    }
  }

  return { checkedModels, findings, unread, alert: buildAlert(findings, unread) }
}
