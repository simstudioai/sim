import { describe, expect, it } from 'vitest'
import { uploadDatasetFileInputSchema } from '@/lib/internal/palantir-foundry/schema'
import { palantirFoundryApplyActionTool } from '@/tools/palantir_foundry/apply_action'
import { palantirFoundryGetObjectTool } from '@/tools/palantir_foundry/get_object'

const auth = { accessToken: 'token', instanceUrl: 'https://acme.palantirfoundry.com' }
const object = { ...auth, ontology: 'ops', objectType: 'WorkOrder' }

function objectPathname(primaryKey: string): string {
  const { url } = palantirFoundryGetObjectTool.request
  if (typeof url !== 'function') throw new Error('expected a URL builder')
  return new URL(url({ ...object, primaryKey })).pathname
}

describe('Palantir Foundry object paths', () => {
  it('keeps a primary key containing slashes in one path segment', () => {
    expect(objectPathname('WO/../10 42')).toBe(
      '/api/v2/ontologies/ops/objects/WorkOrder/WO%2F..%2F10%2042'
    )
  })

  it('refuses a primary key that would climb to the object list', () => {
    expect(() => objectPathname('..')).toThrow('path traversal')
  })
})

describe('Palantir Foundry apply action', () => {
  it('fails when Foundry answers 200 but refused the action', async () => {
    const result = await palantirFoundryApplyActionTool.transformResponse?.(
      Response.json({
        validation: {
          result: 'INVALID',
          submissionCriteria: [
            { result: 'INVALID', configuredFailureMessage: 'Work order is closed' },
          ],
          parameters: { priority: { result: 'INVALID', evaluatedConstraints: [], required: true } },
        },
      })
    )
    expect(result).toMatchObject({
      success: false,
      error: 'Foundry did not apply the action: Work order is closed; invalid parameters: priority',
    })
  })
})

describe('Palantir Foundry dataset upload', () => {
  const upload = {
    ...auth,
    file: { key: 'uploads/a.csv', name: 'a.csv', size: 1 },
    datasetRid: 'ri.foundry.main.dataset.1',
    filePath: 'a.csv',
    transactionType: 'APPEND',
  }

  it('refuses a transaction type Foundry would ignore without a branch', () => {
    expect(uploadDatasetFileInputSchema.safeParse(upload).success).toBe(false)
    expect(uploadDatasetFileInputSchema.safeParse({ ...upload, branchName: 'dev' }).success).toBe(
      true
    )
  })
})
