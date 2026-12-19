/**
 * Regression tests: Azure Blob storage must be fully usable with ONLY
 * AZURE_CONNECTION_STRING set (no AZURE_ACCOUNT_NAME/AZURE_ACCOUNT_KEY) — this
 * is the connection-string auth mode documented as a standalone alternative
 * across .env.example, helm/sim/values.yaml, and env.ts.
 *
 *
 * Under `isolate: false` the storage-service module may already be cached from
 * another test file, bound to the real `@/lib/uploads/config` namespace, so a
 * per-file `vi.mock` of that path would never reach it. Instead this file
 * patches the real config namespace in place (the `USE_*` flags are value
 * exports read at call time) and restores it afterwards. The blob client and
 * Azure SDK are pulled in via dynamic `import()` at call time, so regular
 * `vi.mock` registrations still apply to them.
 */
import { afterAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import * as uploadsConfig from '@/lib/uploads/config'
import { headObject } from '@/lib/uploads/core/storage-service'

const CONNECTION_STRING =
  'DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;BlobEndpoint=http://127.0.0.1:10000/devstoreaccount1;'

const { mockHeadBlobObject, mockGetBlobServiceClient } = vi.hoisted(() => ({
  mockHeadBlobObject: vi.fn(),
  mockGetBlobServiceClient: vi.fn(),
}))

vi.mock('@/lib/uploads/providers/blob/client', () => ({
  headBlobObject: mockHeadBlobObject,
  getBlobServiceClient: mockGetBlobServiceClient,
  parseConnectionString: (connectionString: string) => {
    const accountName = connectionString.match(/AccountName=([^;]+)/)?.[1]
    const accountKey = connectionString.match(/AccountKey=([^;]+)/)?.[1]
    if (!accountName || !accountKey) throw new Error('cannot parse')
    return { accountName, accountKey }
  },
}))

const STORAGE_FLAGS = ['USE_S3_STORAGE', 'USE_BLOB_STORAGE', 'USE_GCS_STORAGE'] as const

const originalFlagValues = STORAGE_FLAGS.map(
  (flag) => [flag, uploadsConfig[flag]] as [string, boolean]
)

function setFlag(flag: (typeof STORAGE_FLAGS)[number], value: boolean): void {
  // eslint-disable-next-line no-import-assign -- the test pins the storage flags on the mocked config module and restores them afterwards
  Object.defineProperty(uploadsConfig, flag, { value, configurable: true })
}

setFlag('USE_S3_STORAGE', false)
setFlag('USE_BLOB_STORAGE', true)
setFlag('USE_GCS_STORAGE', false)

let getStorageConfigSpy: MockInstance<typeof uploadsConfig.getStorageConfig>

afterAll(() => {
  for (const [flag, value] of originalFlagValues) {
    // eslint-disable-next-line no-import-assign -- the test pins the storage flags on the mocked config module and restores them afterwards
    Object.defineProperty(uploadsConfig, flag, { value, configurable: true })
  }
  getStorageConfigSpy.mockRestore()
})

describe('Azure Blob storage — connection-string-only auth', () => {
  beforeEach(() => {
    /** Connection-string-only: accountName/accountKey intentionally absent. */
    getStorageConfigSpy = vi.spyOn(uploadsConfig, 'getStorageConfig').mockReturnValue({
      containerName: 'workspace-files',
      accountName: undefined,
      accountKey: undefined,
      connectionString: CONNECTION_STRING,
    })
    mockHeadBlobObject.mockResolvedValue({ size: 42, contentType: 'text/plain' })
    mockGetBlobServiceClient.mockResolvedValue({
      getContainerClient: () => ({
        getBlockBlobClient: () => ({ url: 'https://devstoreaccount1.blob.core.windows.net/c/k' }),
      }),
    })
  })

  it('headObject does not throw when only connectionString is configured', async () => {
    await expect(headObject('some-key', 'workspace')).resolves.toEqual({
      size: 42,
      contentType: 'text/plain',
    })
    expect(mockHeadBlobObject).toHaveBeenCalled()
  })
})
