import { createHmac } from 'node:crypto'
import { isSimHostedHostname } from '@sim/utils/site'
import { env } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import type { SimConnection } from '@/lib/mothership/generated/sim-transport'

/**
 * Whether `SIM_AGENT_API_URL` names a Mothership the operator runs, which reaches Sim directly,
 * rather than the one on Sim Cloud, which has no route into a self-hosted Sim.
 */
function isOwnMothership(): boolean {
  if (!env.SIM_AGENT_API_URL) return false
  try {
    return !isSimHostedHostname(new URL(env.SIM_AGENT_API_URL).hostname)
  } catch {
    return false
  }
}

/** Server-owned topology; no browser or model input chooses a callback destination. */
export function getSimConnection(override?: SimConnection['mode']): SimConnection {
  const mode =
    override ??
    env.MOTHERSHIP_SIM_TRANSPORT ??
    (isHosted || isOwnMothership() ? 'direct' : 'checkpoint')
  if (mode === 'direct') return { mode }
  return {
    mode,
    channelId: createHmac('sha256', env.INTERNAL_API_SECRET)
      .update('mothership:sim-transport:v1')
      .digest('hex'),
  }
}
