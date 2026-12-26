import type { ChatRequest, ModelSelection } from '@/lib/mothership/generated/protocol'

/** A reasoning effort a chat or the Sim Chat block can run at. */
export type MothershipEffort = NonNullable<ChatRequest['effort']>

export const MOTHERSHIP_EFFORT_OPTIONS: Array<{ value: MothershipEffort; label: string }> = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra High' },
  { value: 'max', label: 'Max' },
]

export const MOTHERSHIP_MODEL_OPTIONS = [
  { value: 'gpt-6-astra', label: 'GPT-6 Astra' },
  { value: 'gpt-6-sol', label: 'GPT-6.1 Sol' },
  { value: 'claude-opus-5-5', label: 'Opus 5.5' },
] satisfies Array<{ value: ModelSelection['model']; label: string }>

/** The effort a chat or Sim Chat block runs at until the user picks one. */
export const DEFAULT_MOTHERSHIP_EFFORT: MothershipEffort = 'medium'

const SIMPLE_EFFORT_VALUES: ReadonlySet<MothershipEffort> = new Set([
  'low',
  'medium',
  'high',
  'xhigh',
])

/** The efforts the Build picker offers, labeled with the effort each one sends. */
export const MOTHERSHIP_SIMPLE_EFFORT_OPTIONS = MOTHERSHIP_EFFORT_OPTIONS.filter((option) =>
  SIMPLE_EFFORT_VALUES.has(option.value)
)

/** Plan runs on Opus; Build leaves the model to the worker. */
const PLAN_MODEL_SELECTION: ModelSelection = { model: 'claude-opus-5-5', fastMode: false }

/** The effort a chat runs at, shared by the effort control and server admission. */
export function resolveMothershipEffort(
  effortChoice: MothershipEffort | null | undefined,
  plan = false
): MothershipEffort {
  const effort = effortChoice ?? DEFAULT_MOTHERSHIP_EFFORT
  // No served model reasons at `none`; a pick stored before it was retired runs at the nearest effort.
  if (effort === 'none') return 'low'
  return !plan && effort === 'max' ? 'xhigh' : effort
}

/**
 * The effort and model a turn of a chat sends: Plan runs on its model, Build leaves the model to
 * the worker, and Assistant sends neither. Typed and task-woken turns both resolve them here: they
 * are part of the cached prompt prefix, so a turn that sends different ones cannot reuse the chat's
 * prompt cache.
 */
export function resolveChatTurnModel(
  mode: 'agent' | 'assistant' | 'build' | 'plan',
  effortChoice: MothershipEffort | null | undefined
): { effort?: MothershipEffort; modelSelection?: ModelSelection } {
  if (mode === 'assistant') return {}
  const plan = mode === 'plan'
  return {
    effort: resolveMothershipEffort(effortChoice, plan),
    ...(plan ? { modelSelection: PLAN_MODEL_SELECTION } : {}),
  }
}
