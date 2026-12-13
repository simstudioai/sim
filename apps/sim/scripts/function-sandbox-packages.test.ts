import { describe, expect, it } from 'vitest'
import {
  FUNCTION_BASE_IMAGE,
  FUNCTION_BASE_NODE_VERSION,
  FUNCTION_BASE_NODE_VERSION_ASSERT,
  FUNCTION_DAYTONA_NODE_INSTALL,
  FUNCTION_DAYTONA_NODE_SHA256,
  FUNCTION_DAYTONA_NODE_URL,
} from '@/scripts/function-sandbox-packages'

describe('Function sandbox package contract', () => {
  it('pins Daytona base and Node bootstrap inputs to immutable verified artifacts', () => {
    expect(FUNCTION_BASE_IMAGE).toMatch(/^python:[\d.]+-slim-trixie@sha256:[0-9a-f]{64}$/)
    expect(FUNCTION_DAYTONA_NODE_URL).toContain(
      `/v${FUNCTION_BASE_NODE_VERSION}/node-v${FUNCTION_BASE_NODE_VERSION}-linux-x64.tar.xz`
    )
    expect(FUNCTION_DAYTONA_NODE_SHA256).toMatch(/^[0-9a-f]{64}$/)
    expect(FUNCTION_DAYTONA_NODE_INSTALL).toContain(FUNCTION_DAYTONA_NODE_URL)
    expect(FUNCTION_DAYTONA_NODE_INSTALL).toContain(FUNCTION_DAYTONA_NODE_SHA256)
    expect(FUNCTION_DAYTONA_NODE_INSTALL).toContain('sha256sum -c -')
    expect(FUNCTION_DAYTONA_NODE_INSTALL).not.toContain('nodesource')
    expect(FUNCTION_BASE_NODE_VERSION_ASSERT).toContain(FUNCTION_BASE_NODE_VERSION)
  })
})
