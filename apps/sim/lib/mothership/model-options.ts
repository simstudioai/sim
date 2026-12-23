import type { ChatRequest, ModelSelection } from '@/lib/mothership/generated/protocol'

/** Shared model and effort choices for chat and the Sim Chat block. */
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

/**
 * Shared by the visible controls, send path and server admission. Build leaves routing to the
 * worker, so its selection is always empty and replaces any model a client sends; Plan selects
 * its Opus default.
 */
export function resolveMothershipModelSettings(
  effortChoice: MothershipEffort | undefined,
  plan = false
): { effort: MothershipEffort; modelSelection: ModelSelection | undefined } {
  let effort = effortChoice ?? DEFAULT_MOTHERSHIP_EFFORT
  // No served model reasons at `none`; a pick stored before it was retired runs at the nearest effort.
  if (effort === 'none') effort = 'low'
  if (!plan && effort === 'max') effort = 'xhigh'
  return {
    effort,
    modelSelection: plan ? { model: 'claude-opus-5-5', fastMode: false } : undefined,
  }
}
