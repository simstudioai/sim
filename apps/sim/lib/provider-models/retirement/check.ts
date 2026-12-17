import {
  type ModelObservation,
  observeProvider,
  RETIREMENT_PROVIDERS,
  UNCHECKED_HOSTED_PROVIDERS,
} from '@/lib/provider-models/retirement/sources'
import {
  getHostedModels,
  getModelSunsetStatus,
  getStaticProviderModels,
  PROVIDER_DEFINITIONS,
} from '@/providers/models'

/** A shutdown this close (or already past) needs the model marked retired before the date. */
const RETIRES_SOON_DAYS = 14
/** A shutdown further out is not reported yet; it is, daily, once it comes this close. */
const ANNOUNCED_HORIZON_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000
/** Every provider request stops here, so the route answers inside the scheduler's 60 seconds. */
const RUN_DEADLINE_MS = 45_000

/**
 * - `retired`: the provider no longer serves the model; mark it `deprecated` with a successor.
 * - `not-found`: the provider no longer lists or finds it, which also happens when Sim's key
 *   cannot reach a model; verify, then mark it `deprecated`.
 * - `retires-soon`: its shutdown is within {@link RETIRES_SOON_DAYS} days or past; mark it
 *   `deprecated` with a successor on that date.
 * - `retirement-announced`: a shutdown within {@link ANNOUNCED_HORIZON_DAYS} days, or a leaving
 *   lifecycle with no date; mark it `legacy`. Once it is, the model is not reported again until it
 *   retires soon.
 */
type RetirementReason = 'retired' | 'not-found' | 'retires-soon' | 'retirement-announced'

interface RetirementFinding {
  provider: string
  model: string
  reason: RetirementReason
  /** Runs on the model are failing now (`retired`, `not-found`), not on a scheduled date. */
  urgent: boolean
  /** The shutdown date the provider announces, as `YYYY-MM-DD`. */
  retiresOn?: string
  /** What the provider answered: a status, code, announcement or shutdown date. */
  evidence: string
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
  /** The text on-call reads (the route logs it), or `null` when nothing needs a person. */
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
    const reason = observation.verify ? 'not-found' : 'retired'
    return { provider, model, reason, urgent: true, evidence: observation.evidence }
  }
  if (observation.kind !== 'served') return null
  const { retiresOn, announcement, tentative } = observation
  if (!retiresOn && !announcement) return null
  const evidence = [announcement, retiresOn && `shutdown date ${retiresOn}`]
    .filter(Boolean)
    .join(', ')
  const announced = { provider, model, retiresOn, evidence, urgent: false }
  const daysLeft = retiresOn ? daysUntil(retiresOn, now) : undefined
  if (tentative) {
    const imminent = daysLeft !== undefined && daysLeft >= 0 && daysLeft <= RETIRES_SOON_DAYS
    return imminent ? { ...announced, reason: 'retires-soon' } : null
  }
  if (daysLeft !== undefined && daysLeft <= RETIRES_SOON_DAYS) {
    return { ...announced, reason: 'retires-soon' }
  }
  if (daysLeft !== undefined && daysLeft > ANNOUNCED_HORIZON_DAYS) return null
  if (getModelSunsetStatus(model) === 'legacy') return null
  return { ...announced, reason: 'retirement-announced' }
}

const ACTIONS: Record<RetirementReason, string> = {
  retired: 'no longer served, mark it deprecated with sunset.replacedBy',
  'not-found':
    "retired, or not available to Sim's key: verify, then mark it deprecated with sunset.replacedBy",
  'retires-soon': 'mark it deprecated with sunset.replacedBy by that date',
  'retirement-announced': 'retirement announced, mark it legacy',
}

function describeFinding({ provider, model, reason, evidence }: RetirementFinding) {
  const providerName = PROVIDER_DEFINITIONS[provider]?.name ?? provider
  return `- ${model} (${providerName}): ${evidence}; ${ACTIONS[reason]}`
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
 * Every provider to read: those the check has a source for, and any other provider serving hosted
 * models that is not excluded on purpose, which then reads as a blind spot until it gets a source.
 */
function providersToCheck(): string[] {
  const hosted = new Set(getHostedModels().map((id) => id.toLowerCase()))
  return Object.keys(PROVIDER_DEFINITIONS).filter(
    (provider) =>
      RETIREMENT_PROVIDERS.includes(provider) ||
      (!(provider in UNCHECKED_HOSTED_PROVIDERS) &&
        getStaticProviderModels(provider).some((model) => hosted.has(model.id.toLowerCase())))
  )
}

/**
 * Compares the static model catalog with what each provider whose models Sim runs on its own keys
 * still serves: a model list where the provider has one (with any shutdown date it announces),
 * otherwise a lookup or one-token request per model. Models already marked `deprecated` are never read. A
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
