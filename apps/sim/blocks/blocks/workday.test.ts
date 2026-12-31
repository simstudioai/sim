import { describe, expect, it } from 'vitest'
import { workdayListWorkersContract } from '@/lib/api/contracts/tools/workday'
import { WorkdayBlock } from '@/blocks/blocks/workday'
import type { BlockToolParamsContext } from '@/blocks/types'

const mapParams = (
  inputs: Record<string, unknown>,
  context?: BlockToolParamsContext
): Record<string, unknown> => WorkdayBlock.tools.config?.params?.(inputs, context) ?? {}

/** On an agent call the stored operation reaches the mapper only on `context`, never in the args. */
describe('Workday change job mapping', () => {
  it('keeps the model newJobProfileId when the tool field is blank', () => {
    expect(
      mapParams({ workerId: '04345', newJobProfileId: 'JP-2' }, { operation: 'change_job' })
        .newJobProfileId
    ).toBe('JP-2')
  })
})

describe('Workday list workers on the canvas', () => {
  it('accepts optional filters left blank or stored as text', () => {
    const inputs = {
      operation: 'list_workers',
      tenantUrl: 'https://wd2-impl-services1.workday.com',
      tenant: 'example',
      username: 'user',
      password: 'not-a-real-password',
      workerType: '',
      changedSince: null,
      activeOnly: 'true',
      includeManagementChain: null,
    }
    const parsed = workdayListWorkersContract.body?.safeParse({ ...inputs, ...mapParams(inputs) })
    expect(parsed?.error).toBeUndefined()
    expect(parsed?.data?.activeOnly).toBe(true)
  })
})
