import { describe, expect, it } from 'vitest'
import { powerbiRefreshDatasetTool } from '@/tools/powerbi/refresh-dataset'

const { body } = powerbiRefreshDatasetTool.request
if (!body) throw new Error('powerbi_refresh_dataset has no request body')

const params = {
  accessToken: 'provider-token',
  groupId: 'workspace-id',
  datasetId: 'dataset-id',
  type: 'ClearValues',
}

/**
 * Power BI refreshes the whole model when `objects` is missing and the whole table when an
 * object has no `partition`, so a dropped target turns a targeted ClearValues into a wider one.
 */
describe('Power BI refresh targets', () => {
  it('refuses an empty object list instead of refreshing the whole model', () => {
    expect(() => body({ ...params, objects: [] })).toThrow('objects must list at least one table')
  })

  it.each([
    ['blank', ''],
    ['non-string', 7],
    ['null', null],
  ])('refuses a %s partition instead of refreshing the whole table', (_case, partition) => {
    const objects = JSON.stringify([{ table: 'Sales', partition }])
    expect(() => body({ ...params, objects })).toThrow(
      'A refresh object partition must be a partition name'
    )
  })
})

/** Power BI rejects PartialBatch with applyRefreshPolicy true, which is also its default. */
describe('Power BI PartialBatch refresh policy', () => {
  it('sends applyRefreshPolicy false when PartialBatch leaves it out', () => {
    expect(body({ ...params, commitMode: 'PartialBatch' })).toMatchObject({
      commitMode: 'PartialBatch',
      applyRefreshPolicy: false,
    })
  })

  it('refuses PartialBatch with applyRefreshPolicy true', () => {
    expect(() => body({ ...params, commitMode: 'PartialBatch', applyRefreshPolicy: true })).toThrow(
      'applyRefreshPolicy must be false with the PartialBatch commit mode'
    )
  })
})
