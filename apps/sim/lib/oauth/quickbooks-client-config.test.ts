import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

import {
  decryptQuickBooksOAuthClientConfig,
  QuickBooksOAuthClientConfigurationError,
} from '@/lib/oauth/quickbooks-client-config'

const { mockDecryptSecret } = encryptionMockFns

describe('QuickBooks OAuth client configuration', () => {
  it('does not reclassify encryption infrastructure failures as invalid configuration', async () => {
    const deploymentError = new Error('encryption key is unavailable')
    mockDecryptSecret.mockRejectedValue(deploymentError)

    await expect(decryptQuickBooksOAuthClientConfig('ciphertext')).rejects.toBe(deploymentError)
    expect(deploymentError).not.toBeInstanceOf(QuickBooksOAuthClientConfigurationError)
  })
})
