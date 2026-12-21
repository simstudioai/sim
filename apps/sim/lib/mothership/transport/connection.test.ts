import { resetEnvMock, setEnv } from '@sim/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { getSimConnection } from '@/lib/mothership/transport/connection'

describe('how a self-hosted Mothership reaches Sim', () => {
  afterEach(resetEnvMock)

  it('polls the Mothership on Sim Cloud, which has no route into this deployment', () => {
    setEnv({ SIM_AGENT_API_URL: undefined, MOTHERSHIP_SIM_TRANSPORT: undefined })
    expect(getSimConnection().mode).toBe('checkpoint')

    setEnv({ SIM_AGENT_API_URL: 'https://www.staging.copilot.sim.ai' })
    expect(getSimConnection().mode).toBe('checkpoint')
  })

  it('lets a Mothership the operator runs call Sim directly', () => {
    setEnv({ SIM_AGENT_API_URL: 'http://mothership:8080', MOTHERSHIP_SIM_TRANSPORT: undefined })
    expect(getSimConnection().mode).toBe('direct')
  })

  it('keeps an explicit MOTHERSHIP_SIM_TRANSPORT', () => {
    setEnv({ SIM_AGENT_API_URL: 'http://mothership:8080', MOTHERSHIP_SIM_TRANSPORT: 'checkpoint' })
    expect(getSimConnection().mode).toBe('checkpoint')
  })
})
