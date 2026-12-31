import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import {
  createMockRequest,
  dbChainMockFns,
  envFlagsMock,
  hybridAuthMockFns,
  resetDbChainMock,
  resetEnvFlagsMock,
  workflowsUtilsMock,
} from '@sim/testing'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { isolatedVmMock, isolatedVmMockFns } from '@sim/testing/mocks/isolated-vm.mock'
import {
  readWorkspaceFileContentMock,
  readWorkspaceFileContentMockFns,
} from '@sim/testing/mocks/read-workspace-file-content.mock'
import { remoteSandboxMock, remoteSandboxMockFns } from '@sim/testing/mocks/remote-sandbox.mock'
import { storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import { uploadsMock } from '@sim/testing/mocks/uploads.mock'
import {
  workspaceFileManagerMock,
  workspaceFileManagerMockFns,
} from '@sim/testing/mocks/workspace-file-manager.mock'
import {
  workspaceFileReferenceMock,
  workspaceFileReferenceMockFns,
} from '@sim/testing/mocks/workspace-file-reference.mock'
import { stripSurroundingSlashes } from '@sim/utils/string'
import { NextRequest } from 'next/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { functionExecuteBodySchema } from '@/lib/api/contracts'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { INTERNAL_EXECUTION_DEADLINE_HEADER } from '@/lib/execution/deadline-header'
import {
  MOUNTED_WORKSPACE_FILES_PROVENANCE_KEY,
  PRIVATE_SECRET_PROVENANCE_BUNDLE_V1,
  PRIVATE_SECRET_PROVENANCE_FIELD,
  PRIVATE_SECRET_PROVENANCE_HEADER,
} from '@/lib/execution/private-tool-metadata'
import { KubernetesSandboxCapacityError } from '@/lib/execution/remote-sandbox/kubernetes/errors'
import {
  attachTrustedSandboxOutputCost,
  MAX_SANDBOX_OUTPUT_BYTES,
  SandboxOutputFileError,
  SandboxOutputLimitError,
} from '@/lib/execution/remote-sandbox/output-limits'
import { SandboxExecutionTimeoutError } from '@/lib/execution/remote-sandbox/timeout'

const {
  mockValidateWorkspaceFileWriteTarget,
  mockWriteWorkspaceFileByPath,
  mockUploadExecutionFile,
  mockMountContributors,
  mockUnprovenancedMountCount,
  mockRenderedMountContributors,
  mockWithCalculatedFormulas,
} = vi.hoisted(() => ({
  mockValidateWorkspaceFileWriteTarget: vi.fn(),
  mockWriteWorkspaceFileByPath: vi.fn(),
  mockUploadExecutionFile: vi.fn(),
  mockMountContributors: vi.fn(),
  mockUnprovenancedMountCount: vi.fn(),
  mockRenderedMountContributors: vi.fn(),
  mockWithCalculatedFormulas: vi.fn(),
}))

vi.mock('@/lib/uploads/documents/xlsx-recalc', () => ({
  withCalculatedFormulas: mockWithCalculatedFormulas,
}))

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

const mockExecuteInIsolatedVM = isolatedVmMockFns.mockExecuteInIsolatedVM

vi.mock('@/lib/execution/isolated-vm', () => isolatedVmMock)

vi.mock('@/lib/execution/remote-sandbox', () => remoteSandboxMock)

vi.mock('@/lib/mothership/tools/sandbox-session', () => ({
  buildMothershipSandboxSession: async (args: { sessionKey: string }) => ({ key: args.sessionKey }),
}))

vi.mock('@/lib/mothership/request/tools/files', () => ({
  FORMAT_TO_CONTENT_TYPE: {
    json: 'application/json',
    csv: 'text/csv',
    txt: 'text/plain',
    md: 'text/markdown',
    html: 'text/html',
  },
  normalizeOutputWorkspaceFileName: vi.fn((p: string) => {
    const normalized = stripSurroundingSlashes(p.trim())
    if (!normalized) throw new Error('Output path must include a file name')
    return normalized.replace(/^files\//, '')
  }),
  resolveOutputFormat: vi.fn(() => 'json'),
  getOutputFileDeclarations: vi.fn((params: Record<string, any>) => {
    if (Array.isArray(params.outputs?.files)) {
      return params.outputs.files.map((file: Record<string, any>) => ({
        path: file.path,
        mode: file.mode === 'overwrite' ? 'overwrite' : 'create',
        sandboxPath: file.sandboxPath,
        mimeType: file.mimeType,
        format: file.format,
      }))
    }
    return params.outputPath
      ? [
          {
            path: params.overwriteFileId || params.outputPath,
            mode: params.overwriteFileId ? 'overwrite' : 'create',
            sandboxPath: params.outputSandboxPath,
            mimeType: params.outputMimeType,
            format: params.outputFormat,
            formatPath: params.outputPath,
            overwriteFileId: params.overwriteFileId,
          },
        ]
      : []
  }),
}))

vi.mock('@/lib/mothership/vfs/resource-writer', () => ({
  validateWorkspaceFileWriteTarget: mockValidateWorkspaceFileWriteTarget,
  writeWorkspaceFileByPath: mockWriteWorkspaceFileByPath,
}))

vi.mock('@/lib/uploads/contexts/workspace/file-manager', () => workspaceFileManagerMock)

vi.mock(
  '@/lib/workspace-files/application/resolve-workspace-file-reference',
  () => workspaceFileReferenceMock
)

vi.mock(
  '@/lib/workspace-files/application/read-workspace-file-content',
  () => readWorkspaceFileContentMock
)

vi.mock('@/lib/uploads', () => uploadsMock)

vi.mock('@/lib/uploads/contexts/execution/file-manager', () => ({
  uploadExecutionFile: mockUploadExecutionFile,
}))

vi.mock('@/lib/workflows/utils', () => workflowsUtilsMock)

/**
 * Only the I/O half is stubbed. Path naming, transports, ceilings and
 * authorization are covered against the real implementation in
 * `sandbox-mounts.test.ts`; what matters here is the wiring — that a marker
 * becomes a mount and that the context variable ends up holding the path.
 */
vi.mock('@/lib/function-execution/sandbox-mounts', () => ({
  planUserFileMounts: (files: Array<{ key: string; name: string }>) =>
    files.map((userFile) => ({ userFile, mountPath: `/tmp/sim/inputs/${userFile.name}` })),
  resolveUserFileMounts: async ({
    planned,
  }: {
    planned: Array<{ userFile: { name: string }; mountPath: string }>
  }) => ({
    contributingFiles: mockMountContributors(),
    renderedContributingFiles: mockRenderedMountContributors(),
    unprovenancedMountCount: mockUnprovenancedMountCount(),
    sandboxFiles: planned.map(({ mountPath }) => ({
      type: 'url' as const,
      path: mountPath,
      url: 'https://presigned.example/object',
    })),
    manifest: planned.map(({ userFile, mountPath }) => ({
      name: userFile.name,
      path: mountPath,
      size: 1,
      type: 'application/pdf',
    })),
  }),
}))

import { clearLargeValueCacheForTests } from '@/lib/execution/payloads/cache'
import { isLargeArrayManifest } from '@/lib/execution/payloads/large-array-manifest-metadata'
import {
  isLargeValueRef,
  LARGE_VALUE_THRESHOLD_BYTES,
} from '@/lib/execution/payloads/large-value-ref'
import * as fileMaterialization from '@/lib/execution/payloads/materialization.server'
import { executeFunctionRequest } from '@/lib/function-execution/execute-request'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const { mockFetchWorkspaceFileBuffer, mockGetWorkspaceFile, mockUpdateWorkspaceFileContent } =
  workspaceFileManagerMockFns
const { mockResolveWorkspaceFileReference } = workspaceFileReferenceMockFns
const { mockExecuteInSandbox, mockExecuteShellInSandbox } = remoteSandboxMockFns
const { mockUploadFile } = storageServiceMockFns
const { mockDecryptSecret, mockEncryptSecret } = encryptionMockFns
mockDecryptSecret.mockImplementation(async (value: string) => ({
  decrypted: value === 'encrypted:mounted-secret' ? 'mounted-secret' : value,
}))
mockEncryptSecret.mockImplementation(async (value: string) => ({
  encrypted: `encrypted:${value}`,
  iv: 'iv',
}))

async function POST(
  request: NextRequest,
  resolvedSecretTraceRegistry?: ResolvedSecretTraceRegistry
): Promise<Response> {
  const auth = await hybridAuthMockFns.mockCheckInternalAuth(request)
  if (!auth.success || !auth.userId) {
    return Response.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'Request body must be valid JSON' }, { status: 400 })
  }
  const parsed = functionExecuteBodySchema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: 'Invalid request data', details: parsed.error.issues },
      { status: 400 }
    )
  }

  return executeFunctionRequest({ headers: request.headers, signal: request.signal }, parsed.data, {
    attributedUserId: auth.userId,
    resolvedSecretTraceRegistry,
    principal: {
      kind: 'delegated',
      serviceId: 'executor',
      subjectUserId: auth.userId,
      workspaceId: parsed.data.workspaceId ?? 'workspace-test',
      delegationId: 'function-test',
      audience: 'sim:function-executions',
      issuedAt: new Date(Date.now() - 1_000),
      expiresAt: new Date(Date.now() + 60_000),
      delegationContext: {
        kind: 'workflow_execution',
        workflowId: parsed.data.workflowId ?? 'workflow-test',
        ...(parsed.data.executionId ? { executionId: parsed.data.executionId } : {}),
      },
    },
    ...(auth.sandboxProfile === 'mothership' ? { sandboxProfile: 'mothership' } : {}),
  })
}

afterAll(resetEnvFlagsMock)

/**
 * A `<block.file.path>` reference as it reaches the function runtime: the resolver
 * leaves a mount marker in the context variables, which is what asks this run for a
 * sandbox filesystem.
 */
const MOUNT_REF = {
  __simSandboxFileMount: true,
  version: 1,
  file: {
    id: 'file_1',
    name: 'doc.pdf',
    url: 'https://storage.example/doc.pdf',
    size: 12,
    type: 'application/pdf',
    key: 'execution/workspace-1/wf-1/exec-1/abc/doc.pdf',
    context: 'execution',
  },
}

describe('Function execution request', () => {
  beforeEach(() => {
    resetDbChainMock()
    readWorkspaceFileContentMockFns.mockReadWorkspaceFileContent.mockImplementation(async () => ({
      content: await workspaceFileManagerMockFns.mockFetchWorkspaceFileBuffer(),
    }))
    mockWithCalculatedFormulas.mockImplementation(async (buffer: Buffer) => buffer)
    mockMountContributors.mockReturnValue(undefined)
    mockUnprovenancedMountCount.mockReturnValue(0)
    mockRenderedMountContributors.mockReturnValue(undefined)
    mockUploadExecutionFile.mockImplementation(async (context, buffer, name, type) => ({
      id: 'execution-file-1',
      key: `execution/${context.workspaceId}/${context.workflowId}/${context.executionId}/file/${name}`,
      context: 'execution',
      name,
      type,
      size: buffer.length,
      url: 'https://presigned.example/output',
    }))
    envFlagsMock.isRemoteSandboxEnabled = false
    envFlagsMock.isMothershipSandboxEnabled = false

    hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValue({
      success: true,
      userId: 'user-123',
      authType: 'internal_jwt',
    })

    mockExecuteInIsolatedVM.mockResolvedValue({ result: 'test', stdout: '' })
    mockUploadFile.mockImplementation(async ({ customKey }) => ({ key: customKey }))
    clearLargeValueCacheForTests()

    mockExecuteInSandbox.mockResolvedValue({
      result: 'e2b success',
      stdout: 'e2b output',
      sandboxId: 'test-sandbox-id',
    })
    mockExecuteShellInSandbox.mockResolvedValue({
      result: null,
      stdout: '',
      sandboxId: 'test-shell-sandbox-id',
    })
    mockGetWorkspaceFile.mockResolvedValue({
      id: 'wf_existing',
      name: 'existing.png',
      size: 10,
      type: 'image/png',
      url: '/api/files/view/existing',
      key: 'workspace/existing.png',
    })
    mockUpdateWorkspaceFileContent.mockResolvedValue({
      id: 'wf_existing',
      name: 'existing.png',
      size: 20,
      type: 'image/png',
      url: '/api/files/view/existing',
      key: 'workspace/existing.png',
    })
    mockResolveWorkspaceFileReference.mockResolvedValue({
      id: 'wf_existing',
      workspaceId: 'workspace-1',
      name: 'existing.txt',
      size: 0,
      key: 'workspace/existing.txt',
    })
    mockFetchWorkspaceFileBuffer.mockResolvedValue(Buffer.alloc(0))
    mockValidateWorkspaceFileWriteTarget.mockImplementation(async ({ target }) => ({
      mode: target.mode,
      vfsPath: target.path,
    }))
    mockWriteWorkspaceFileByPath.mockImplementation(async ({ target, buffer }) => ({
      id: `wf_${String(target.path).split('/').pop()?.replace(/\W+/g, '_') || 'file'}`,
      name: String(target.path).split('/').pop() || 'file',
      vfsPath: target.path,
      downloadUrl: `/api/files/view/${encodeURIComponent(target.path)}`,
      mode: target.mode,
      size: buffer.length,
      contentType: target.mimeType || 'application/octet-stream',
    }))
  })

  describe('Security Tests', () => {
    it('should reject unauthorized requests', async () => {
      hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValueOnce({
        success: false,
        error: 'Unauthorized',
      })

      const req = createMockRequest('POST', {
        code: 'return "test"',
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data).toHaveProperty('error', 'Unauthorized')
    })

    it('rejects a sandbox output export through the workspace-file application policy', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        cost: { input: 0, output: 0, total: 0.00012345 },
        exportedFiles: { '/tmp/out.txt': 'owned by attacker' },
      })
      mockWriteWorkspaceFileByPath.mockRejectedValueOnce(
        new OrchestrationError('forbidden', 'Insufficient workspace permissions')
      )

      const req = createMockRequest('POST', {
        code: 'print("done")',
        language: 'python',
        workspaceId: 'workspace-victim',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        outputs: {
          files: [{ path: 'files/README.md', mode: 'overwrite', sandboxPath: '/tmp/out.txt' }],
        },
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data).toHaveProperty('error', 'Insufficient workspace permissions')
      expect(data.output.cost).toEqual({ input: 0, output: 0, total: 0.00012345 })
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledTimes(1)
    })

    it('runs import-free JavaScript in isolated-vm without a remote provider', async () => {
      const req = createMockRequest('POST', {
        code: 'return "test"',
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.output.result).toBe('test')
      expect(mockExecuteInIsolatedVM).toHaveBeenCalledTimes(1)
      expect(mockExecuteInSandbox).not.toHaveBeenCalled()
      expect(mockExecuteShellInSandbox).not.toHaveBeenCalled()
    })

    it.each([
      { language: 'python', code: 'return 42' },
      { language: 'shell', code: 'echo ready' },
      { language: 'javascript', code: "import _ from 'lodash'\nreturn 1" },
    ])(
      'points a $language run without a remote provider to the sandbox setup guide',
      async ({ language, code }) => {
        const response = await POST(createMockRequest('POST', { language, code }))
        const data = await response.json()

        expect(data.success).toBe(false)
        expect(data.error).toContain('https://docs.sim.ai/platform/self-hosting/sandboxes')
        expect(mockExecuteInSandbox).not.toHaveBeenCalled()
        expect(mockExecuteShellInSandbox).not.toHaveBeenCalled()
      }
    )

    it('keeps the self-hosting guide out of the error on Sim Cloud', async () => {
      envFlagsMock.isHosted = true
      try {
        const response = await POST(createMockRequest('POST', { language: 'python', code: 'x' }))
        const data = await response.json()

        expect(data.success).toBe(false)
        expect(data.error).toContain('requires a remote code sandbox')
        expect(data.error).not.toContain('self-hosting')
      } finally {
        envFlagsMock.isHosted = false
      }
    })

    it.each([
      { language: 'python', code: 'return 42', kind: 'code' },
      { language: 'shell', code: 'echo ready', kind: 'shell' },
    ])(
      'meters a standard workflow Function $kind sandbox and preserves its cost',
      async ({ language, code, kind }) => {
        envFlagsMock.isRemoteSandboxEnabled = true
        const cost = { input: 0, output: 0, total: 0.00012345 }
        const executeSandbox = kind === 'shell' ? mockExecuteShellInSandbox : mockExecuteInSandbox
        executeSandbox.mockResolvedValueOnce({
          result: 42,
          stdout: 'ready',
          sandboxId: `sandbox-${kind}`,
          cost,
        })

        const response = await POST(
          createMockRequest('POST', {
            code,
            language,
            workflowId: 'workflow-1',
            workspaceId: 'workspace-1',
            executionId: 'execution-1',
          })
        )
        const data = await response.json()

        expect(response.status).toBe(200)
        expect(executeSandbox).toHaveBeenCalledWith(expect.objectContaining({ meterUsage: true }))
        expect(data.output.cost).toEqual(cost)
      }
    )

    it.each([
      {
        language: 'javascript',
        code: 'import "node:path"\nthrow new Error("boom")',
        kind: 'code',
      },
      { language: 'python', code: 'raise ValueError("boom")', kind: 'code' },
      { language: 'shell', code: 'exit 1', kind: 'shell' },
    ])(
      'preserves sandbox cost in a failed remote $language Function response',
      async ({ language, code, kind }) => {
        envFlagsMock.isRemoteSandboxEnabled = true
        const cost = { input: 0, output: 0, total: 0.00012345 }
        const executeSandbox = kind === 'shell' ? mockExecuteShellInSandbox : mockExecuteInSandbox
        executeSandbox.mockResolvedValueOnce({
          result: null,
          stdout: 'boom',
          error: 'boom',
          sandboxId: `sandbox-${language}`,
          cost,
        })

        const response = await POST(
          createMockRequest('POST', {
            code,
            language,
            workflowId: 'workflow-1',
            workspaceId: 'workspace-1',
            executionId: 'execution-1',
          })
        )
        const data = await response.json()

        expect(response.status).toBe(422)
        expect(executeSandbox).toHaveBeenCalledWith(expect.objectContaining({ meterUsage: true }))
        expect(data.output.cost).toEqual(cost)
      }
    )

    it('does not meter a non-workflow remote Function call', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true

      const response = await POST(
        createMockRequest('POST', {
          code: 'import path from "node:path"\nreturn path.sep',
          language: 'javascript',
        })
      )

      expect(response.status).toBe(200)
      expect(mockExecuteInSandbox).toHaveBeenCalledWith(
        expect.objectContaining({ meterUsage: false })
      )
    })

    it('keeps a custom Function tool local even when workflow context is present', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true

      const response = await POST(
        createMockRequest('POST', {
          code: 'return 42',
          language: 'python',
          workflowId: 'workflow-1',
          workspaceId: 'workspace-1',
          executionId: 'execution-1',
          isCustomTool: true,
        })
      )

      expect(response.status).toBe(200)
      expect(mockExecuteInIsolatedVM).toHaveBeenCalledOnce()
      expect(mockExecuteInSandbox).not.toHaveBeenCalled()
    })

    it('does not accept a Mothership sandbox profile from the request body', async () => {
      const req = createMockRequest('POST', {
        code: 'return "test"',
        sandboxProfile: 'mothership',
      })

      const response = await POST(req)

      expect(response.status).toBe(200)
      expect(mockExecuteInIsolatedVM).toHaveBeenCalledTimes(1)
      expect(mockExecuteInSandbox).not.toHaveBeenCalled()
    })

    it('fails closed when a trusted Mothership call has no configured image', async () => {
      hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValueOnce({
        success: true,
        userId: 'user-123',
        authType: 'internal_jwt',
        sandboxProfile: 'mothership',
      })

      const response = await POST(
        createMockRequest('POST', { code: 'return "test"', language: 'javascript' })
      )

      expect(response.status).toBe(503)
      await expect(response.json()).resolves.toMatchObject({
        success: false,
        error: 'Mothership code sandbox is not configured',
      })
      expect(mockExecuteInIsolatedVM).not.toHaveBeenCalled()
      expect(mockExecuteInSandbox).not.toHaveBeenCalled()
    })

    it.each([{ language: 'javascript', code: 'return 42' }])(
      'runs trusted Mothership $language in the Mothership sandbox image',
      async ({ language, code }) => {
        envFlagsMock.isMothershipSandboxEnabled = true
        hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValueOnce({
          success: true,
          userId: 'user-123',
          authType: 'internal_jwt',
          sandboxProfile: 'mothership',
        })

        const response = await POST(createMockRequest('POST', { code, language }))

        expect(response.status).toBe(200)
        expect(mockExecuteInSandbox).toHaveBeenCalledWith(
          expect.objectContaining({
            language,
            sandboxKind: 'mothership',
            meterUsage: false,
          })
        )
        expect(mockExecuteInIsolatedVM).not.toHaveBeenCalled()
      }
    )

    it('runs trusted Mothership Shell in the Mothership sandbox image', async () => {
      envFlagsMock.isMothershipSandboxEnabled = true
      hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValueOnce({
        success: true,
        userId: 'user-123',
        authType: 'internal_jwt',
        sandboxProfile: 'mothership',
      })

      const response = await POST(
        createMockRequest('POST', { code: 'echo ready', language: 'shell' })
      )

      expect(response.status).toBe(200)
      expect(mockExecuteShellInSandbox).toHaveBeenCalledWith(
        expect.objectContaining({ sandboxKind: 'mothership', meterUsage: false })
      )
    })

    it.each([
      {
        language: 'javascript',
        code: 'return { template: "{{API_KEY}}", name: "environmentVariables" }',
      },
      { language: 'python', code: '__sim_result__ = {"template": "{{API_KEY}}"}' },
      { language: 'shell', code: "printf '%s' '{{API_KEY}}'" },
    ])(
      'preserves literal $language templates in trusted Mothership code with an explicitly mounted secret',
      async ({ language, code }) => {
        envFlagsMock.isMothershipSandboxEnabled = true
        hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValueOnce({
          success: true,
          userId: 'user-123',
          authType: 'internal_jwt',
          sandboxProfile: 'mothership',
        })
        const secret = 'private-test-value-938'
        const response = await POST(
          createMockRequest('POST', {
            code,
            language,
            envVars: { API_KEY: secret },
            secretScope: 'selected',
            mountedSecrets: ['API_KEY'],
          })
        )
        expect(response.status).toBe(200)
        const request =
          language === 'shell'
            ? mockExecuteShellInSandbox.mock.calls.at(-1)?.[0]
            : mockExecuteInSandbox.mock.calls.at(-1)?.[0]
        expect(request.code).toContain('{{API_KEY}}')
        expect(request.code).not.toContain(secret)
      }
    )

    it.each([{ language: 'javascript', code: 'return 42' }])(
      'runs trusted Mothership $language in the selected Function-based Sim sandbox',
      async ({ language, code }) => {
        envFlagsMock.isRemoteSandboxEnabled = true
        hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValueOnce({
          success: true,
          userId: 'user-123',
          authType: 'internal_jwt',
          sandboxProfile: 'mothership',
        })

        const response = await POST(
          createMockRequest('POST', {
            code,
            language,
            workspaceId: 'workspace-1',
            sandboxId: 'sandbox-1',
          })
        )

        expect(response.status).toBe(200)
        const request = mockExecuteInSandbox.mock.calls.at(-1)?.[0]
        expect(request).toMatchObject({
          language,
          workspaceId: 'workspace-1',
          sandboxId: 'sandbox-1',
        })
        expect(request).not.toHaveProperty('sandboxKind')
      }
    )

    it('runs trusted Mothership Shell in the selected Sim sandbox', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValueOnce({
        success: true,
        userId: 'user-123',
        authType: 'internal_jwt',
        sandboxProfile: 'mothership',
      })

      const response = await POST(
        createMockRequest('POST', {
          code: 'kubectl version --client',
          language: 'shell',
          workspaceId: 'workspace-1',
          sandboxId: 'sandbox-1',
        })
      )

      expect(response.status).toBe(200)
      const request = mockExecuteShellInSandbox.mock.calls.at(-1)?.[0]
      expect(request).toMatchObject({
        workspaceId: 'workspace-1',
        sandboxId: 'sandbox-1',
      })
      expect(request).not.toHaveProperty('sandboxKind')
    })

    it('does not treat the Mothership base as a fallback for a selected Sim sandbox', async () => {
      envFlagsMock.isMothershipSandboxEnabled = true
      hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValueOnce({
        success: true,
        userId: 'user-123',
        authType: 'internal_jwt',
        sandboxProfile: 'mothership',
      })

      const response = await POST(
        createMockRequest('POST', {
          code: 'return 42',
          language: 'javascript',
          workspaceId: 'workspace-1',
          sandboxId: 'sandbox-1',
        })
      )

      expect(response.status).toBe(503)
      await expect(response.json()).resolves.toMatchObject({
        error: 'The Function code sandbox is not configured',
      })
      expect(mockExecuteInSandbox).not.toHaveBeenCalled()
      expect(mockExecuteInIsolatedVM).not.toHaveBeenCalled()
    })

    it('forces import-free JavaScript into the remote runtime when a Sim sandbox is selected', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true

      const response = await POST(
        createMockRequest('POST', {
          code: 'return 42',
          language: 'javascript',
          workspaceId: 'workspace-1',
          sandboxId: 'sandbox-1',
        })
      )

      expect(response.status).toBe(200)
      expect(mockExecuteInSandbox).toHaveBeenCalledWith(
        expect.objectContaining({
          language: 'javascript',
          workspaceId: 'workspace-1',
          sandboxId: 'sandbox-1',
        })
      )
      expect(mockExecuteInIsolatedVM).not.toHaveBeenCalled()
    })
  })

  describe('Basic Function Execution', () => {
    it('hoists every static import, with the comment above it, and keeps the body on its lines', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true

      const response = await POST(
        createMockRequest('POST', {
          code: [
            'const label = "sep"',
            '// joins paths',
            'import path from "node:path"',
            'return label + path.sep',
          ].join('\n'),
          language: 'javascript',
        })
      )

      expect(response.status).toBe(200)
      const code: string = mockExecuteInSandbox.mock.calls.at(-1)?.[0].code
      expect(code).toContain('// joins paths\nimport path from "node:path"\n')
      expect(code).toContain('const label = "sep"\n      \n      \n      return label + path.sep')
    })

    it.each([
      ['a require call', 'const path = require("node:path")\nreturn path.sep', 1],
      ['an optional require call', 'const path = require?.("node:path")\nreturn path.sep', 1],
      ['code that does not parse', 'import path from "node:path"\nreturn (', 0],
      [
        'code whose only error a parser can recover from',
        'import path from "node:path"\nlet a = 1\nlet a = 2\nreturn path.sep',
        0,
      ],
    ])('sends %s to the remote sandbox only when it loads modules', async (_, code, calls) => {
      envFlagsMock.isRemoteSandboxEnabled = true

      await POST(createMockRequest('POST', { code, language: 'javascript' }))

      expect(mockExecuteInSandbox).toHaveBeenCalledTimes(calls)
    })

    it('compacts large array result fields to manifests when execution context is durable', async () => {
      // Compaction cost scales with element count, so a few wide rows cross the threshold cheaply.
      const rowCount = 64
      mockExecuteInIsolatedVM.mockResolvedValueOnce({
        result: {
          rows: Array.from({ length: rowCount }, (_, index) => ({
            key: `SIM-${index}`,
            payload: 'x'.repeat(LARGE_VALUE_THRESHOLD_BYTES / rowCount),
          })),
        },
        stdout: '',
      })

      const req = createMockRequest('POST', {
        code: 'return rows',
        workflowId: 'workflow-1',
        workspaceId: 'workspace-1',
        executionId: 'execution-1',
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(isLargeArrayManifest(data.output.result.rows)).toBe(true)
      expect(data.output.result.rows).toMatchObject({
        __simLargeArrayManifest: true,
        kind: 'array',
        totalCount: rowCount,
      })
    })

    it('keeps large string result fields as generic large value refs', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({
        result: {
          text: 'x'.repeat(9 * 1024 * 1024),
        },
        stdout: '',
      })

      const req = createMockRequest('POST', {
        code: 'return text',
        workflowId: 'workflow-1',
        workspaceId: 'workspace-1',
        executionId: 'execution-1',
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(isLargeValueRef(data.output.result.text)).toBe(true)
    })

    it('captures secret provenance before a large result is compacted', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({
        result: { text: `${'x'.repeat(9 * 1024 * 1024)}secret-at-the-end` },
        stdout: '',
      })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return {{API_KEY}}',
            envVars: { API_KEY: 'secret-at-the-end' },
            workflowId: 'workflow-1',
            workspaceId: 'workspace-1',
            executionId: 'execution-1',
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )
      const data = await response.json()

      expect(isLargeValueRef(data.output.result.text)).toBe(true)
      expect(data.__resolvedSecretNames).toEqual(['API_KEY'])
    })

    it('exports a .jpg declared without a format as image/jpeg bytes, never as base64 text', async () => {
      // The sandbox reads a .jpg back as base64; the exporter used to classify it by its
      // (unknown) output format, default to json, and store the base64 string verbatim.
      envFlagsMock.isRemoteSandboxEnabled = true
      const jpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64')
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        cost: { input: 0, output: 0, total: 0.0001 },
        exportedFiles: {
          '/home/user/thumbs/01.jpg': jpegBase64,
          '/home/user/summary.json': '{"ok":true}',
        },
      })

      const req = createMockRequest('POST', {
        code: 'print("done")',
        language: 'python',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        outputs: {
          files: [
            {
              path: 'files/thumbs/01.jpg',
              mode: 'create',
              sandboxPath: '/home/user/thumbs/01.jpg',
            },
            { path: 'files/summary.json', mode: 'create', sandboxPath: '/home/user/summary.json' },
          ],
        },
      })

      const response = await POST(req)
      expect(response.status).toBe(200)
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledTimes(2)
      const [jpgCall, jsonCall] = mockWriteWorkspaceFileByPath.mock.calls.map((call) => call[0])
      expect(jpgCall.target).toEqual(expect.objectContaining({ path: 'files/thumbs/01.jpg' }))
      expect(jpgCall.inferredMimeType).toBe('image/jpeg')
      expect(Buffer.from(jpgCall.buffer).equals(Buffer.from(jpegBase64, 'base64'))).toBe(true)
      expect(jsonCall.target).toEqual(expect.objectContaining({ path: 'files/summary.json' }))
      expect(jsonCall.inferredMimeType).toBe('application/json')
      expect(Buffer.from(jsonCall.buffer).toString('utf-8')).toBe('{"ok":true}')
    })

    it('exports a single .jpg declared without a format as image/jpeg bytes (single-file path)', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const jpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64')
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        cost: { input: 0, output: 0, total: 0.0001 },
        exportedFiles: { '/home/user/thumbs/02.jpg': jpegBase64 },
      })

      const req = createMockRequest('POST', {
        code: 'print("done")',
        language: 'python',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        outputs: {
          files: [
            {
              path: 'files/thumbs/02.jpg',
              mode: 'create',
              sandboxPath: '/home/user/thumbs/02.jpg',
            },
          ],
        },
      })

      const response = await POST(req)
      expect(response.status).toBe(200)
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledTimes(1)
      const call = mockWriteWorkspaceFileByPath.mock.calls[0]?.[0]
      expect(call.target).toEqual(expect.objectContaining({ path: 'files/thumbs/02.jpg' }))
      expect(call.inferredMimeType).toBe('image/jpeg')
      expect(Buffer.from(call.buffer).equals(Buffer.from(jpegBase64, 'base64'))).toBe(true)
    })

    it("keeps the code's returned rows beside the sandbox export receipt", async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const rows = [{ name: 'Ada' }, { name: 'Grace' }]
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: rows,
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        exportedFiles: { '/home/user/report.txt': 'name\nAda\nGrace\n' },
      })

      const response = await POST(
        createMockRequest('POST', {
          code: '__sim_result__ = [{"name": "Ada"}, {"name": "Grace"}]',
          language: 'python',
          workspaceId: 'workspace-1',
          outputs: {
            files: [
              {
                path: 'files/report.txt',
                sandboxPath: '/home/user/report.txt',
                mimeType: 'text/plain',
              },
            ],
          },
        })
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      // The table writer and the returned-value file writer both read
      // `output.result`, so the export receipt must not displace the rows.
      expect(data.output.result).toEqual(rows)
      expect(data.output.exported).toEqual({
        message: expect.stringContaining('Sandbox file exported to files/report.txt'),
        files: [
          expect.objectContaining({
            fileId: 'wf_report_txt',
            vfsPath: 'files/report.txt',
            sandboxPath: '/home/user/report.txt',
          }),
        ],
      })
      expect(data.output.message).toBe(data.output.exported.message)
      expect(data.resources).toEqual([expect.objectContaining({ path: 'files/report.txt' })])
    })

    it('keeps the export receipt and stdout beside returned rows on the JavaScript sandbox path', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const rows = [{ name: 'Ada' }, { name: 'Grace' }]
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: rows,
        stdout: 'wrote 2 rows\n',
        sandboxId: 'sandbox-123',
        exportedFiles: { '/home/user/report.csv': 'name\nAda\nGrace\n' },
      })

      const response = await POST(
        createMockRequest('POST', {
          code: 'console.log("wrote 2 rows"); return [{ name: "Ada" }, { name: "Grace" }]',
          language: 'javascript',
          workspaceId: 'workspace-1',
          outputs: {
            files: [
              {
                path: 'files/report.csv',
                sandboxPath: '/home/user/report.csv',
                mimeType: 'text/csv',
              },
            ],
          },
        })
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(mockExecuteInSandbox).toHaveBeenCalledWith(
        expect.objectContaining({
          language: 'javascript',
          outputSandboxPaths: ['/home/user/report.csv'],
        })
      )
      // Both outputs survive: the table writer reads `result`, the receipt
      // rides in `exported`, and stdout is the agent's only diagnostic.
      expect(data.output.result).toEqual(rows)
      expect(data.output.exported.files).toHaveLength(1)
      expect(data.output.exported.files[0]).toEqual(
        expect.objectContaining({
          vfsPath: 'files/report.csv',
          sandboxPath: '/home/user/report.csv',
        })
      )
      expect(data.output.stdout).toBe('wrote 2 rows')
      expect(data.output.message).toBe(data.output.exported.message)
    })

    it('atomically classifies text exports and acknowledges the durable v2 capability', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: '',
        sandboxId: 'sandbox-123',
        exportedFiles: { '/home/user/secret.txt': 'Bearer secret-value' },
      })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'print("{{API_KEY}}")',
            language: 'python',
            workspaceId: 'workspace-1',
            envVars: { API_KEY: 'secret-value' },
            outputs: {
              files: [
                {
                  path: 'files/secret.txt',
                  sandboxPath: '/home/user/secret.txt',
                  mimeType: 'text/plain',
                },
              ],
            },
          },
          {
            'x-sim-request-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
          }
        )
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(response.headers.get('x-sim-private-tool-metadata')).toBe(
        'resolved-secret-names-durable-files-v2'
      )
      expect(data).not.toHaveProperty('__resolvedSecretFileNames')
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledWith(
        expect.objectContaining({
          secretProvenance: {
            status: 'exact',
            entries: [
              {
                name: 'API_KEY',
                encryptedValue: 'encrypted:secret-value',
                sourceUserId: 'user-123',
                sourceWorkspaceId: 'workspace-1',
              },
            ],
          },
        })
      )
    })

    it('classifies exports exact-empty when the only compiled secret is exempt, still reporting its name', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: '',
        sandboxId: 'sandbox-123',
        exportedFiles: {
          '/home/user/secret.txt': 'Bearer secret-value',
          '/home/user/small.jpg': '/9j/4AAQ',
        },
      })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'print("{{API_KEY}}")',
            language: 'python',
            workspaceId: 'workspace-1',
            envVars: { API_KEY: 'secret-value' },
            unredactedSecretNames: ['API_KEY'],
            outputs: {
              files: [
                {
                  path: 'files/secret.txt',
                  sandboxPath: '/home/user/secret.txt',
                  mimeType: 'text/plain',
                },
                {
                  path: 'files/small.jpg',
                  sandboxPath: '/home/user/small.jpg',
                  mimeType: 'image/jpeg',
                },
              ],
            },
          },
          {
            'x-sim-request-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
          }
        )
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      // The text export carries the exempt plaintext yet records no entry for it.
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.objectContaining({ path: 'files/secret.txt' }),
          secretProvenance: { status: 'exact', entries: [] },
        })
      )
      // With only exempt material in scope the binary export must not lock as unknown.
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.objectContaining({ path: 'files/small.jpg' }),
          secretProvenance: { status: 'exact', entries: [] },
        })
      )
      // The exemption changes file classification only — the usage trail still sees the name.
      expect(data.__resolvedSecretNames).toEqual(['API_KEY'])
    })

    it('classifies text exports against private mounted-file provenance', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: '',
        sandboxId: 'sandbox-123',
        exportedFiles: { '/home/user/copied.txt': 'Bearer mounted-secret' },
      })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'print("done")',
            language: 'python',
            workspaceId: 'workspace-1',
            outputs: {
              files: [
                {
                  path: 'files/copied.txt',
                  sandboxPath: '/home/user/copied.txt',
                  mimeType: 'text/plain',
                },
              ],
            },
            [PRIVATE_SECRET_PROVENANCE_FIELD]: {
              version: 1,
              complete: true,
              selections: [
                {
                  key: MOUNTED_WORKSPACE_FILES_PROVENANCE_KEY,
                  provenance: {
                    version: 1,
                    complete: true,
                    entries: [{ encryptedValue: 'encrypted:mounted-secret' }],
                    scope: { userId: 'user-123', workspaceId: 'workspace-1' },
                  },
                },
              ],
            },
          },
          {
            'x-sim-request-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
            [PRIVATE_SECRET_PROVENANCE_HEADER]: PRIVATE_SECRET_PROVENANCE_BUNDLE_V1,
          }
        )
      )

      expect(response.status).toBe(200)
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledWith(
        expect.objectContaining({
          secretProvenance: {
            status: 'exact',
            entries: [
              {
                name: 'MOUNTED_FILE_SECRET',
                encryptedValue: 'encrypted:mounted-secret',
                sourceUserId: 'user-123',
                sourceWorkspaceId: 'workspace-1',
              },
            ],
          },
        })
      )
    })

    it('rejects a partial mounted-file provenance envelope before execution', async () => {
      const response = await POST(
        createMockRequest('POST', {
          code: 'return 1',
          [PRIVATE_SECRET_PROVENANCE_FIELD]: {
            version: 1,
            complete: true,
            selections: [
              {
                key: MOUNTED_WORKSPACE_FILES_PROVENANCE_KEY,
                provenance: { version: 1, complete: true, entries: [] },
              },
            ],
          },
        })
      )

      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({
        success: false,
        error: 'Mounted file secret provenance is invalid',
      })
      expect(mockExecuteInIsolatedVM).not.toHaveBeenCalled()
      expect(mockExecuteInSandbox).not.toHaveBeenCalled()
    })

    it('does not rewrite a static export path that happens to equal a resolved secret', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: '',
        sandboxId: 'sandbox-123',
        exportedFiles: { '/home/user/report.txt': 'safe content' },
      })

      const response = await POST(
        createMockRequest('POST', {
          code: 'print("done")',
          language: 'python',
          workspaceId: 'workspace-1',
          envVars: { API_KEY: 'secret-value' },
          outputs: {
            files: [
              {
                path: 'files/report-secret-value.txt',
                sandboxPath: '/home/user/report.txt',
                mimeType: 'text/plain',
              },
            ],
          },
        })
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.objectContaining({ path: 'files/report-secret-value.txt' }),
          secretProvenance: { status: 'exact', entries: [] },
        })
      )
      expect(JSON.stringify(data)).toContain('files/report-secret-value.txt')
    })

    it('classifies a binary export exact-empty when no secret was in scope', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: '',
        sandboxId: 'sandbox-123',
        exportedFiles: { '/home/user/small.jpg': '/9j/4AAQ' },
      })

      const response = await POST(
        createMockRequest('POST', {
          code: 'print("done")',
          language: 'python',
          workspaceId: 'workspace-1',
          outputs: {
            files: [
              {
                path: 'files/small.jpg',
                sandboxPath: '/home/user/small.jpg',
                mimeType: 'image/jpeg',
              },
            ],
          },
        })
      )

      expect(response.status).toBe(200)
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledWith(
        expect.objectContaining({ secretProvenance: { status: 'exact', entries: [] } })
      )
    })

    it('classifies a binary export exact-empty when ordinary files were mounted without secret provenance', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: '',
        sandboxId: 'sandbox-123',
        exportedFiles: { '/home/user/small.jpg': '/9j/4AAQ' },
      })

      const response = await POST(
        createMockRequest('POST', {
          code: 'print("done")',
          language: 'python',
          workspaceId: 'workspace-1',
          _sandboxFiles: [{ path: '/home/user/in.bin', content: 'mounted bytes' }],
          outputs: {
            files: [
              {
                path: 'files/small.jpg',
                sandboxPath: '/home/user/small.jpg',
                mimeType: 'image/jpeg',
              },
            ],
          },
        })
      )

      expect(response.status).toBe(200)
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledWith(
        expect.objectContaining({ secretProvenance: { status: 'exact', entries: [] } })
      )
    })

    it('rejects one oversized sandbox output before creating a workspace file buffer', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        exportedFiles: {
          '/home/user/report.json': 'x'.repeat(MAX_SANDBOX_OUTPUT_BYTES + 1),
        },
      })

      const req = createMockRequest('POST', {
        code: 'print("done")',
        language: 'python',
        workspaceId: 'workspace-1',
        outputs: {
          files: [
            {
              path: 'files/report.json',
              sandboxPath: '/home/user/report.json',
              mimeType: 'application/json',
            },
          ],
        },
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toBe(`Sandbox output files exceed ${MAX_SANDBOX_OUTPUT_BYTES} bytes total`)
      expect(mockValidateWorkspaceFileWriteTarget).not.toHaveBeenCalled()
      expect(mockWriteWorkspaceFileByPath).not.toHaveBeenCalled()
    })

    it('rejects cumulative sandbox output size before validating workspace destinations', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const fileSize = MAX_SANDBOX_OUTPUT_BYTES / 2 + 1
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        exportedFiles: {
          '/home/user/first.json': 'x'.repeat(fileSize),
          '/home/user/second.json': 'y'.repeat(fileSize),
        },
      })

      const req = createMockRequest('POST', {
        code: 'print("done")',
        language: 'python',
        workspaceId: 'workspace-1',
        outputs: {
          files: [
            {
              path: 'files/first.json',
              sandboxPath: '/home/user/first.json',
              mimeType: 'application/json',
            },
            {
              path: 'files/second.json',
              sandboxPath: '/home/user/second.json',
              mimeType: 'application/json',
            },
          ],
        },
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toBe(`Sandbox output files exceed ${MAX_SANDBOX_OUTPUT_BYTES} bytes total`)
      expect(mockValidateWorkspaceFileWriteTarget).not.toHaveBeenCalled()
      expect(mockWriteWorkspaceFileByPath).not.toHaveBeenCalled()
    })

    it('preserves output-limit classification from provider-side size inspection', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const error = new SandboxOutputLimitError(MAX_SANDBOX_OUTPUT_BYTES + 1)
      const cost = { input: 0, output: 0, total: 0.00023456 }
      attachTrustedSandboxOutputCost(error, cost)
      mockExecuteInSandbox.mockRejectedValueOnce(error)

      const req = createMockRequest('POST', {
        code: 'print("done")',
        language: 'python',
        workspaceId: 'workspace-1',
        outputs: {
          files: [
            {
              path: 'files/report.json',
              sandboxPath: '/home/user/report.json',
            },
          ],
        },
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toBe(`Sandbox output files exceed ${MAX_SANDBOX_OUTPUT_BYTES} bytes total`)
      expect(data.output.cost).toEqual(cost)
      expect(mockWriteWorkspaceFileByPath).not.toHaveBeenCalled()
    })

    it('reports a sandbox that found no capacity as is, not as a crash', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const message =
        'Sandbox pod sim-sbx-a did not start before its create deadline (Unschedulable). The cluster may be out of capacity for sandboxes.'
      mockExecuteInSandbox.mockRejectedValueOnce(new KubernetesSandboxCapacityError(message))

      const response = await POST(
        createMockRequest('POST', {
          code: 'print("done")',
          language: 'python',
          workspaceId: 'workspace-1',
        })
      )
      const data = await response.json()

      expect(response.status).toBe(503)
      expect(data.error).toBe(message)
    })

    it('rejects non-regular sandbox output paths as a client error', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockRejectedValueOnce(new SandboxOutputFileError('/out/link.json'))

      const response = await POST(
        createMockRequest('POST', {
          code: 'print("done")',
          language: 'python',
          workspaceId: 'workspace-1',
          outputs: {
            files: [{ path: 'files/report.json', sandboxPath: '/out/link.json' }],
          },
        })
      )
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toContain('must reference a regular file')
      expect(data.output.cost).toBeUndefined()
      expect(mockWriteWorkspaceFileByPath).not.toHaveBeenCalled()
    })

    it.each(['/', '///', ' / '])(
      'rejects malformed workspace output destination %j before sandbox execution',
      async (path) => {
        envFlagsMock.isRemoteSandboxEnabled = true

        const response = await POST(
          createMockRequest('POST', {
            code: 'print("done")',
            language: 'python',
            workspaceId: 'workspace-1',
            outputs: {
              files: [{ path, sandboxPath: '/out/report.json' }],
            },
          })
        )
        const data = await response.json()

        expect(response.status).toBe(400)
        expect(data.error).toBe('Output path must include a file name')
        expect(mockExecuteInSandbox).not.toHaveBeenCalled()
        expect(mockExecuteShellInSandbox).not.toHaveBeenCalled()
      }
    )

    it('prevalidates all sandbox output destinations before writing any files', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        cost: { input: 0, output: 0, total: 0.00023456 },
        exportedFiles: {
          '/home/user/first.json': '{"first":true}',
          '/home/user/second.json': '{"second":true}',
        },
      })
      mockValidateWorkspaceFileWriteTarget
        .mockResolvedValueOnce({ mode: 'create', vfsPath: 'files/first.json' })
        .mockRejectedValueOnce(new Error('Directory not yet created: files/missing'))

      const req = createMockRequest('POST', {
        code: 'print("done")',
        language: 'python',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        outputs: {
          files: [
            {
              path: 'files/first.json',
              mode: 'create',
              sandboxPath: '/home/user/first.json',
            },
            {
              path: 'files/missing/second.json',
              mode: 'create',
              sandboxPath: '/home/user/second.json',
            },
          ],
        },
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.success).toBe(false)
      expect(data.error).toContain('Directory not yet created')
      expect(data.output.cost).toEqual({ input: 0, output: 0, total: 0.00023456 })
      expect(mockWriteWorkspaceFileByPath).not.toHaveBeenCalled()
    })

    it('rejects duplicate sandbox output destinations before writing files', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        exportedFiles: {
          '/home/user/first.json': '{"first":true}',
          '/home/user/second.json': '{"second":true}',
        },
      })
      mockValidateWorkspaceFileWriteTarget.mockResolvedValue({
        mode: 'create',
        vfsPath: 'files/dupe.json',
      })

      const req = createMockRequest('POST', {
        code: 'print("done")',
        language: 'python',
        workspaceId: 'workspace-1',
        outputs: {
          files: [
            {
              path: 'files/dupe.json',
              mode: 'create',
              sandboxPath: '/home/user/first.json',
            },
            {
              path: 'files/dupe.json',
              mode: 'create',
              sandboxPath: '/home/user/second.json',
            },
          ],
        },
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.success).toBe(false)
      expect(data.error).toContain('Duplicate sandbox output destination')
      expect(mockWriteWorkspaceFileByPath).not.toHaveBeenCalled()
    })

    it('returns a targeted error when a declared sandbox output is missing', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        exportedFiles: {},
      })

      const req = createMockRequest('POST', {
        code: 'print("done")',
        language: 'python',
        workspaceId: 'workspace-1',
        outputs: {
          files: [
            {
              path: 'files/missing.json',
              mode: 'create',
              sandboxPath: '/home/user/missing.json',
            },
          ],
        },
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.success).toBe(false)
      expect(data.error).toContain('Sandbox file "/home/user/missing.json" was not found')
      expect(mockWriteWorkspaceFileByPath).not.toHaveBeenCalled()
    })

    it('routes plain JavaScript to the remote sandbox when it declares a sandboxPath output', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true

      const req = createMockRequest('POST', {
        code: 'return "content"',
        language: 'javascript',
        workspaceId: 'workspace-1',
        outputs: {
          files: [
            {
              path: 'files/doc.md',
              mode: 'overwrite',
              sandboxPath: '/home/user/doc.md',
            },
          ],
        },
      })

      await POST(req)

      // Needing a sandbox filesystem selects the remote runtime the same way a
      // selected sandbox image does. Refusing here instead would dead-end the
      // caller: "add an import" is not a fix anyone should have to discover.
      expect(mockExecuteInSandbox).toHaveBeenCalled()
      expect(mockExecuteInIsolatedVM).not.toHaveBeenCalled()
    })

    it('refuses sandbox file inputs/outputs when no remote sandbox is configured', async () => {
      envFlagsMock.isRemoteSandboxEnabled = false

      const req = createMockRequest('POST', {
        code: 'return "content"',
        language: 'javascript',
        workspaceId: 'workspace-1',
        contextVariables: { doc: MOUNT_REF },
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(422)
      expect(data.success).toBe(false)
      expect(data.error).toContain('no sandbox filesystem')
      expect(mockExecuteInIsolatedVM).not.toHaveBeenCalled()
      expect(mockExecuteInSandbox).not.toHaveBeenCalled()
      expect(mockWriteWorkspaceFileByPath).not.toHaveBeenCalled()
    })

    it('refuses sandbox file inputs/outputs for a custom tool, which always runs in isolated-vm', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true

      const req = createMockRequest('POST', {
        code: 'return "content"',
        language: 'javascript',
        workspaceId: 'workspace-1',
        isCustomTool: true,
        contextVariables: { doc: MOUNT_REF },
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(422)
      expect(data.success).toBe(false)
      expect(data.error).toContain('custom tools always run in the isolated JavaScript VM')
      expect(mockExecuteInSandbox).not.toHaveBeenCalled()
    })

    it('reports a harvest the sandbox refused as a 400 carrying its reason', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockRejectedValueOnce(
        Object.assign(new Error('Sandbox produced 21 files in /tmp/sim/outputs'), {
          code: 'sandbox_output_not_exportable',
        })
      )

      const req = createMockRequest('POST', {
        code: 'x',
        language: 'python',
        workspaceId: 'workspace-1',
      })

      const response = await POST(req)
      const data = await response.json()

      // Writing too many files is the caller's to fix, so it must not surface
      // as an opaque 500 that hides the count and the remedy.
      expect(response.status).toBe(400)
      expect(data.error).toContain('21 files')
    })

    it('refuses an unknown tracked execution mount before running code', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const updatedAt = new Date('2026-01-01T00:00:00Z')
      mockMountContributors.mockReturnValue([
        {
          fileId: 'execution-file-1',
          key: 'execution/workspace-1/workflow-1/execution-1/a/input.zip',
          context: 'execution',
          contentUpdatedAt: updatedAt,
        },
      ])
      dbChainMockFns.limit.mockResolvedValue([
        {
          fileContentUpdatedAt: updatedAt,
          secretProvenanceVersion: 1,
          provenanceContentUpdatedAt: updatedAt,
          status: 'unknown',
          entries: [],
        },
      ])

      const response = await POST(
        createMockRequest('POST', {
          code: 'x = 1',
          language: 'python',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        })
      )
      expect(response.status).toBe(400)
      expect((await response.json()).error).toContain('File secret provenance is unavailable')
      expect(mockExecuteInSandbox).not.toHaveBeenCalled()
      expect(mockUploadExecutionFile).not.toHaveBeenCalled()
    })

    it('refuses a plaintext harvest carrying a secret from context variables', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const plaintext = 'table-input-secret-value'
      const registry = new ResolvedSecretTraceRegistry(
        [
          {
            name: 'API_KEY',
            plaintext,
            encryptedValue: plaintext,
            scope: 'workspace',
          },
        ],
        { userId: 'user-123', workspaceId: 'workspace-1' }
      )
      registry.recordResolvedAtInputPath('API_KEY', plaintext, ['contextVariables', 'token'])
      const buffer = Buffer.from(plaintext)
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: null,
        stdout: '',
        sandboxId: 'sbx',
        collectedFiles: [
          {
            relativePath: 'report.txt',
            path: '/tmp/sim/outputs/report.txt',
            contentBase64: buffer.toString('base64'),
            byteLength: buffer.length,
          },
        ],
      })

      const response = await POST(
        createMockRequest('POST', {
          code: 'x = token',
          language: 'python',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          contextVariables: { token: plaintext },
        }),
        registry
      )
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.success).toBe(false)
      expect(data.error).toContain('report.txt')
      expect(data.error).toContain('contains a resolved secret value and was not returned')
      expect(data.output.result).toBeNull()
      expect(data.output).not.toHaveProperty('files')
      expect(JSON.stringify(data)).not.toContain(plaintext)
    })

    it('refuses a harvested file when runtime provenance has a decryption fault', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const registry = new ResolvedSecretTraceRegistry([], {
        userId: 'user-123',
        workspaceId: 'workspace-1',
      })
      registry.markIncomplete('entry-decrypt-failed')
      const contentUpdatedAt = new Date('2026-01-01T00:00:00Z')
      mockMountContributors.mockReturnValue([
        {
          fileId: 'legacy-file',
          key: 'execution/workspace-1/workflow-1/execution-1/a/input.txt',
          context: 'execution',
          contentUpdatedAt,
        },
      ])
      dbChainMockFns.limit.mockResolvedValue([
        {
          fileContentUpdatedAt: contentUpdatedAt,
          secretProvenanceVersion: null,
          provenanceContentUpdatedAt: null,
          status: null,
          entries: null,
        },
      ])
      const buffer = Buffer.from('ordinary file')
      mockExecuteInSandbox.mockResolvedValue({
        result: null,
        stdout: '',
        sandboxId: 'sbx',
        collectedFiles: [
          {
            relativePath: 'report.zip',
            path: '/tmp/sim/outputs/report.zip',
            contentBase64: buffer.toString('base64'),
            byteLength: buffer.length,
          },
        ],
      })
      const response = await POST(
        createMockRequest('POST', {
          code: 'x = 1',
          language: 'python',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        }),
        registry
      )
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.success).toBe(false)
      expect(data.error).toContain('report.zip')
      expect(data.error).toContain('was not returned')
      expect(data.output.result).toBeNull()
      expect(data.output).not.toHaveProperty('files')
    })

    it('does not taint a secret-free mounted file with unrelated secrets from an earlier block', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const updatedAt = new Date('2026-01-01T00:00:00Z')
      const scope = { userId: 'user-123', workspaceId: 'workspace-1' }
      const registry = new ResolvedSecretTraceRegistry([], scope)
      await registry.importProvenance(
        {
          version: 1,
          complete: true,
          scope,
          entries: [{ name: 'OTHER_SECRET', encryptedValue: 'unrelated-secret-value' }],
        },
        { trusted: true }
      )
      mockMountContributors.mockReturnValue([
        {
          fileId: 'execution-file-1',
          key: 'execution/workspace-1/workflow-1/execution-1/a/input.txt',
          context: 'execution',
          contentUpdatedAt: updatedAt,
        },
      ])
      dbChainMockFns.limit.mockResolvedValue([
        {
          fileContentUpdatedAt: updatedAt,
          secretProvenanceVersion: 1,
          provenanceContentUpdatedAt: updatedAt,
          status: 'exact',
          entries: [],
        },
      ])
      const buffer = Buffer.from('archive without secret inputs')
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: null,
        stdout: '',
        sandboxId: 'sbx',
        collectedFiles: [
          {
            relativePath: 'result.zip',
            path: '/tmp/sim/outputs/result.zip',
            contentBase64: buffer.toString('base64'),
            byteLength: buffer.length,
          },
        ],
      })
      const response = await POST(
        createMockRequest('POST', {
          code: 'x = 1',
          language: 'python',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        }),
        registry
      )
      expect(response.status).toBe(200)
      expect(mockUploadExecutionFile.mock.calls[0][5]).toEqual({ status: 'exact', entries: [] })
    })

    it('scans a harvested plaintext secret even under a binary file name', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: null,
        stdout: '',
        sandboxId: 'sbx',
        collectedFiles: [
          {
            path: '/tmp/sim/outputs/leak.png',
            relativePath: 'leak.png',
            // Valid UTF-8 carrying the resolved secret, named as an image.
            contentBase64: Buffer.from('token=super-secret-value').toString('base64'),
            byteLength: 24,
          },
        ],
      })

      const req = createMockRequest('POST', {
        // The placeholder has to be in the code: compiling it is what puts the
        // resolved value in scope for the output scan.
        code: 'token = {{MY_SECRET}}',
        language: 'python',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        envVars: { MY_SECRET: 'super-secret-value' },
      })

      const response = await POST(req)
      const data = await response.json()

      // Classifying by file name let a secret written as plaintext under a
      // binary extension skip the only provenance guard and be returned with a
      // downloadable URL. Content decides now, so the name cannot dodge it.
      expect(response.status).toBe(400)
      expect(data.error).toContain('leak.png')
      expect(data.error).toContain('resolved secret')
    })

    it('scans a harvested secret even when one invalid byte makes it non-UTF-8', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: null,
        stdout: '',
        sandboxId: 'sbx',
        collectedFiles: [
          {
            path: '/tmp/sim/outputs/mixed.bin',
            relativePath: 'mixed.bin',
            // Literal secret plus one invalid byte, so the buffer is not valid
            // UTF-8 — which used to be enough to skip the scan entirely.
            contentBase64: Buffer.concat([
              Buffer.from('token=super-secret-value'),
              Buffer.from([0xff]),
            ]).toString('base64'),
            byteLength: 25,
          },
        ],
      })

      const req = createMockRequest('POST', {
        code: 'token = {{MY_SECRET}}',
        language: 'python',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        envVars: { MY_SECRET: 'super-secret-value' },
      })

      const response = await POST(req)
      const data = await response.json()

      // A lossy UTF-8 decode keeps ASCII runs intact, so the literal is still
      // there to find — appending a byte must not buy an exemption.
      expect(response.status).toBe(400)
      expect(data.error).toContain('mixed.bin')
      expect(data.error).toContain('resolved secret')
    })

    it('mounts a <block.file.path> reference and hands the code its path', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true

      const req = createMockRequest('POST', {
        code: 'x',
        language: 'python',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        contextVariables: { doc: MOUNT_REF },
      })

      await POST(req)

      const call = mockExecuteInSandbox.mock.calls[0]?.[0]
      expect(call.sandboxFiles).toEqual([
        { type: 'url', path: '/tmp/sim/inputs/doc.pdf', url: 'https://presigned.example/object' },
      ])
      // The marker must not survive into the code's view of the variable — the
      // whole point is that every language sees a plain path string.
      const runtimePayload = call.privateInputs
        .map((input: { content: string }) => input.content)
        .find((content: string) => content.includes('contextVariables'))
      expect(runtimePayload).toContain('/tmp/sim/inputs/doc.pdf')
      expect(runtimePayload).not.toContain('__simSandboxFileMount')
    })

    it.each(['python', 'shell'])(
      'exports a chat %s harvest through workspace policy without workflow context',
      async (language) => {
        envFlagsMock.isMothershipSandboxEnabled = true
        hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValue({
          success: true,
          userId: 'user-123',
          authType: 'internal_jwt',
          sandboxProfile: 'mothership',
        })
        const bytes = Buffer.from([0, 255, 13, 10, 42])
        const runtimeResult = {
          result: 'kept-result',
          stdout: 'kept-stdout',
          sandboxId: 'sbx',
          collectedFiles: [
            {
              path: '/tmp/sim/outputs/call-test/report.txt',
              relativePath: 'report.txt',
              contentBase64: bytes.toString('base64'),
              byteLength: bytes.length,
            },
          ],
        }
        const sandbox = language === 'shell' ? mockExecuteShellInSandbox : mockExecuteInSandbox
        sandbox.mockResolvedValueOnce(runtimeResult)
        const response = await POST(
          createMockRequest('POST', {
            code: 'x',
            language,
            workspaceId: 'workspace-1',
            sandboxSessionKey: 'same-chat',
          })
        )
        const data = await response.json()
        expect(response.status).toBe(200)
        expect(data.output.result).toBe('kept-result')
        expect(data.output.stdout).toBe('kept-stdout')
        expect(data.resources).toEqual([
          expect.objectContaining({ type: 'file', path: 'files/report.txt' }),
        ])
        expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledWith(
          expect.objectContaining({
            workspaceId: 'workspace-1',
            target: expect.objectContaining({ path: 'files/report.txt', mode: 'create' }),
            buffer: bytes,
          })
        )
        expect(mockUploadFile).not.toHaveBeenCalled()
      }
    )

    it('refuses a recalculated workbook larger than the output limit', async () => {
      envFlagsMock.isMothershipSandboxEnabled = true
      hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValue({
        success: true,
        userId: 'user-123',
        authType: 'internal_jwt',
        sandboxProfile: 'mothership',
      })
      const workbook = Buffer.from('PK\x03\x04 openpyxl workbook')
      mockWithCalculatedFormulas.mockResolvedValueOnce(Buffer.alloc(MAX_SANDBOX_OUTPUT_BYTES + 1))
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: null,
        stdout: '',
        sandboxId: 'sbx',
        collectedFiles: [
          {
            path: '/tmp/sim/outputs/call-test/model.xlsx',
            relativePath: 'model.xlsx',
            contentBase64: workbook.toString('base64'),
            byteLength: workbook.length,
          },
        ],
      })

      const response = await POST(
        createMockRequest('POST', {
          code: 'x',
          language: 'python',
          workspaceId: 'workspace-1',
          sandboxSessionKey: 'same-chat',
        })
      )

      expect(response.status).toBe(400)
      expect(mockWriteWorkspaceFileByPath).not.toHaveBeenCalled()
    })

    const NOTES = Buffer.from('notes')

    it.each([
      ['alone', false],
      ['beside another file', true],
    ])(
      'saves formula results into a workbook the agent harvests from its workbench %s',
      async (_name, withNotes) => {
        envFlagsMock.isMothershipSandboxEnabled = true
        hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValue({
          success: true,
          userId: 'user-123',
          authType: 'internal_jwt',
          sandboxProfile: 'mothership',
        })
        const workbook = Buffer.from('PK\x03\x04 openpyxl workbook')
        const recalculated = Buffer.from('PK\x03\x04 recalculated workbook')
        mockWithCalculatedFormulas.mockResolvedValueOnce(recalculated)
        const collect = (relativePath: string, content: Buffer) => ({
          path: `/tmp/sim/outputs/call-test/${relativePath}`,
          relativePath,
          contentBase64: content.toString('base64'),
          byteLength: content.length,
        })
        mockExecuteInSandbox.mockResolvedValueOnce({
          result: null,
          stdout: '',
          sandboxId: 'sbx',
          collectedFiles: [
            collect('model.xlsx', workbook),
            ...(withNotes ? [collect('notes.txt', NOTES)] : []),
          ],
        })

        const response = await POST(
          createMockRequest('POST', {
            code: 'x',
            language: 'python',
            workspaceId: 'workspace-1',
            sandboxSessionKey: 'same-chat',
          })
        )

        expect(response.status).toBe(200)
        expect(mockWithCalculatedFormulas).toHaveBeenCalledWith(
          workbook,
          'model.xlsx',
          expect.any(AbortSignal)
        )
        expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledWith(
          expect.objectContaining({ buffer: recalculated })
        )
      }
    )

    it.each([
      ['alone', false],
      ['beside another file', true],
    ])(
      'never rewrites a workbook a workflow Function block exports %s',
      async (_name, withNotes) => {
        envFlagsMock.isRemoteSandboxEnabled = true
        const workbook = Buffer.from('PK\x03\x04 user workbook')
        mockExecuteInSandbox.mockResolvedValueOnce({
          result: null,
          stdout: '',
          sandboxId: 'sbx',
          exportedFiles: {
            '/home/user/model.xlsx': workbook.toString('base64'),
            ...(withNotes ? { '/home/user/notes.txt': NOTES.toString('utf-8') } : {}),
          },
        })

        const response = await POST(
          createMockRequest('POST', {
            code: 'x',
            language: 'python',
            workspaceId: 'workspace-1',
            outputs: {
              files: [
                { path: 'files/model.xlsx', sandboxPath: '/home/user/model.xlsx' },
                ...(withNotes
                  ? [{ path: 'files/notes.txt', sandboxPath: '/home/user/notes.txt' }]
                  : []),
              ],
            },
          })
        )

        expect(response.status).toBe(200)
        expect(mockWithCalculatedFormulas).not.toHaveBeenCalled()
        expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledWith(
          expect.objectContaining({ buffer: workbook })
        )
      }
    )

    it('still requires workflow context for ordinary Function file harvests', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: null,
        stdout: '',
        sandboxId: 'sbx',
        collectedFiles: [
          {
            path: '/tmp/sim/outputs/a.txt',
            relativePath: 'a.txt',
            contentBase64: 'YQ==',
            byteLength: 1,
          },
        ],
      })
      const response = await POST(
        createMockRequest('POST', { code: 'x', language: 'python', workspaceId: 'workspace-1' })
      )
      expect(response.status).toBe(400)
      expect((await response.json()).error).toContain('workflow, and execution context')
      expect(mockWriteWorkspaceFileByPath).not.toHaveBeenCalled()
    })

    it.each([
      ['a mount with no provenance source', true],
      ['no mounts', false],
    ] as const)('keeps workbench use available for %s', async (_label, mounted) => {
      envFlagsMock.isMothershipSandboxEnabled = true
      mockUnprovenancedMountCount.mockReturnValue(mounted ? 1 : 0)
      hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValue({
        success: true,
        userId: 'user-123',
        authType: 'internal_jwt',
        sandboxProfile: 'mothership',
      })
      const response = await POST(
        createMockRequest('POST', {
          code: 'x',
          language: 'python',
          workspaceId: 'workspace-1',
          sandboxSessionKey: 'chat-session',
          ...(mounted ? { contextVariables: { doc: MOUNT_REF } } : {}),
        })
      )
      expect(response.status).toBe(200)
      const session = mockExecuteInSandbox.mock.calls.at(-1)?.[0].session
      expect(session.key).toBe('chat-session')
      expect(session.unprovenancedInputs).not.toBe(true)
    })

    it('gives overlapping calls in one persistent workbench distinct automatic export directories', async () => {
      envFlagsMock.isMothershipSandboxEnabled = true
      hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValue({
        success: true,
        userId: 'user-123',
        authType: 'internal_jwt',
        sandboxProfile: 'mothership',
      })
      const responses = await Promise.all(
        ['python', 'shell'].map((language) =>
          POST(
            createMockRequest('POST', {
              code: 'x',
              language,
              workspaceId: 'workspace-1',
              sandboxSessionKey: 'same-chat',
            })
          )
        )
      )
      expect(responses.map((response) => response.status)).toEqual([200, 200])
      const python = mockExecuteInSandbox.mock.calls.at(-1)?.[0]
      const shell = mockExecuteShellInSandbox.mock.calls.at(-1)?.[0]
      expect(python.session.key).toBe('same-chat')
      expect(shell.session.key).toBe('same-chat')
      expect(python.outputSandboxDir).toMatch(/^\/tmp\/sim\/outputs\/call-/)
      expect(shell.outputSandboxDir).toMatch(/^\/tmp\/sim\/outputs\/call-/)
      expect(python.outputSandboxDir).not.toBe(shell.outputSandboxDir)
    })

    it('rejects sandbox file mounts when the call would run in isolated-vm', async () => {
      const req = createMockRequest('POST', {
        code: 'return 1',
        language: 'javascript',
        workspaceId: 'workspace-1',
        _sandboxFiles: [{ path: '/home/user/files/data.csv', content: 'a,b\n1,2' }],
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(422)
      expect(data.success).toBe(false)
      // No remote sandbox is enabled in this test, so the remediation must name
      // that cause instead of suggesting python (which would also fail without one).
      expect(data.error).toContain('No remote code sandbox is enabled')
      expect(mockExecuteInIsolatedVM).not.toHaveBeenCalled()
    })

    it('flags an overwrite export whose bytes are identical to the current file content as unchanged', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const staleContent = '# doc\nunchanged mounted content\n'
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        exportedFiles: { '/home/user/doc.md': staleContent },
      })
      mockResolveWorkspaceFileReference.mockResolvedValue({
        id: 'wf_doc',
        name: 'doc.md',
        size: Buffer.byteLength(staleContent, 'utf-8'),
        key: 'workspace/doc.md',
      })
      mockFetchWorkspaceFileBuffer.mockResolvedValue(Buffer.from(staleContent, 'utf-8'))

      const req = createMockRequest('POST', {
        code: 'print("done")',
        language: 'python',
        workspaceId: 'workspace-1',
        outputs: {
          files: [
            {
              path: 'files/doc.md',
              mode: 'overwrite',
              sandboxPath: '/home/user/doc.md',
              mimeType: 'text/markdown',
            },
          ],
        },
      })

      const response = await POST(req)
      const data = await response.json()

      // Idempotent overwrites (retries, unchanged regenerations) must not fail;
      // the write proceeds and the receipt carries the loud unchanged signal so
      // the model can tell its "new content" never reached the sandbox file.
      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledTimes(1)
      expect(data.output.result).toBe('done')
      expect(data.output.exported.files[0].unchanged).toBe(true)
      expect(data.output.message).toContain('byte-identical to the previous version')
      expect(data.output.message).toContain('/home/user/doc.md')
    })

    it('continues an overwrite when the advisory comparison fails', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const newContent = '# doc\nnew content\n'
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        exportedFiles: { '/home/user/doc.md': newContent },
      })
      mockResolveWorkspaceFileReference.mockRejectedValueOnce(
        new Error('comparison storage unavailable')
      )

      const response = await POST(
        createMockRequest('POST', {
          code: 'print("done")',
          language: 'python',
          workspaceId: 'workspace-1',
          outputs: {
            files: [
              {
                path: 'files/doc.md',
                mode: 'overwrite',
                sandboxPath: '/home/user/doc.md',
                mimeType: 'text/markdown',
              },
            ],
          },
        })
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledTimes(1)
      expect(data.output.exported.files[0]).toMatchObject({ unchanged: false })
      expect(data.output.exported.files[0]).not.toHaveProperty('previousSize')
    })

    it('reports size, previousSize, and sha256 receipts on a successful overwrite export', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const newContent = '# doc\nnew content\n'
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'done',
        stdout: 'ok',
        sandboxId: 'sandbox-123',
        exportedFiles: { '/home/user/doc.md': newContent },
      })
      mockResolveWorkspaceFileReference.mockResolvedValue({
        id: 'wf_doc',
        name: 'doc.md',
        size: 36728,
        key: 'workspace/doc.md',
      })

      const req = createMockRequest('POST', {
        code: 'print("done")',
        language: 'python',
        workspaceId: 'workspace-1',
        outputs: {
          files: [
            {
              path: 'files/doc.md',
              mode: 'overwrite',
              sandboxPath: '/home/user/doc.md',
              mimeType: 'text/markdown',
            },
          ],
        },
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      // Sizes differ, so the current content is never downloaded for comparison.
      expect(mockFetchWorkspaceFileBuffer).not.toHaveBeenCalled()
      const [exportedFile] = data.output.exported.files
      expect(exportedFile.size).toBe(Buffer.byteLength(newContent, 'utf-8'))
      expect(exportedFile.previousSize).toBe(36728)
      expect(exportedFile.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(exportedFile.unchanged).toBe(false)
      expect(data.output.message).toContain('replaced 36728 bytes')
      expect(data.output.message).toContain('sha256:')
      // The python wrapper prints the marker with a leading \n so it always
      // starts a fresh line even after non-newline-terminated user output.
      const e2bCode = mockExecuteInSandbox.mock.calls[0][0].code as string
      expect(e2bCode).toContain("print('\\n__SIM_RESULT__=' + json.dumps(__sim_result__))")
    })

    it('runs complete Python modules without nesting their main guard inside a function', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const source = [
        'import subprocess',
        '',
        'def main():',
        '    subprocess.run(["bq", "version"], check=True)',
        '',
        'if __name__ == "__main__":',
        '    main()',
      ].join('\n')

      const response = await POST(
        createMockRequest('POST', {
          code: source,
          language: 'python',
          workspaceId: 'workspace-1',
        })
      )

      expect(response.status).toBe(200)
      const e2bCode = mockExecuteInSandbox.mock.calls[0][0].code as string
      expect(e2bCode).toContain('compile(__sim_source__, "<sim-function-module>", "exec")')
      expect(e2bCode).toContain('__sim_exec_globals__["__name__"] = "__main__"')
      expect(e2bCode).toContain(JSON.stringify(source))
      expect(e2bCode).not.toContain('def __sim_main__():\n    import subprocess')
    })

    it('supports a Fellows-style Python module that invokes bq and exports a deterministic archive', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const archiveBase64 =
        'UEsDBBQAAAAIAAAAIQAcWyFBIAAAAB8AAAAMAAAAcHJldmlldy5odG1ss8kwtHNLzcnJLy9WcM4vzUvOzFEIT03Nzqm00QdKAQBQSwECFAMUAAAACAAAACEAHFshQSAAAAAfAAAADAAAAAAAAAAAAAAAgAEAAAAAcHJldmlldy5odG1sUEsFBgAAAAABAAEAOgAAAEoAAAAAAA=='
      const source = readFileSync(
        new URL('../execution/remote-sandbox/fixtures/fellows-council-weekly.py', import.meta.url),
        'utf8'
      )
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: null,
        stdout: 'generated 1 preview',
        sandboxId: 'sandbox-123',
        cost: { input: 0, output: 0, total: 0.00034567 },
        exportedFiles: { '/tmp/fellows-previews.zip': archiveBase64 },
      })

      const response = await POST(
        createMockRequest('POST', {
          code: source,
          language: 'python',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          sandboxId: 'fellows-sandbox',
          envVars: {
            AIRTABLE_PAT: 'stub-airtable-token',
            ANTHROPIC_API_KEY: 'stub-anthropic-key',
            GOOGLE_SERVICE_ACCOUNT_JSON:
              '{"type":"service_account","project_id":"fixture-project"}',
            NCBI_API_KEY: 'stub-ncbi-key',
          },
          outputs: {
            files: [
              {
                path: 'files/fellows-previews.zip',
                sandboxPath: '/tmp/fellows-previews.zip',
                mimeType: 'application/zip',
              },
            ],
          },
        })
      )

      expect(response.status).toBe(200)
      await expect(response.clone().json()).resolves.toMatchObject({
        output: { cost: { input: 0, output: 0, total: 0.00034567 } },
      })
      const sandboxRequest = mockExecuteInSandbox.mock.calls[0][0]
      expect(sandboxRequest.code).toContain("['bq', 'query'")
      expect(sandboxRequest.code).toContain('__sim_exec_globals__["__name__"] = "__main__"')
      expect(sandboxRequest.sandboxId).toBe('fellows-sandbox')
      expect(sandboxRequest.outputSandboxPaths).toEqual(['/tmp/fellows-previews.zip'])
      expect(mockWriteWorkspaceFileByPath).toHaveBeenCalledWith(
        expect.objectContaining({
          buffer: Buffer.from(archiveBase64, 'base64'),
          target: expect.objectContaining({ path: 'files/fellows-previews.zip' }),
        })
      )
    })

    it('retains Function-body return semantics for Python snippets', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true

      await POST(
        createMockRequest('POST', {
          code: 'value = 41\nreturn value + 1',
          language: 'python',
          workspaceId: 'workspace-1',
        })
      )

      const e2bCode = mockExecuteInSandbox.mock.calls[0][0].code as string
      expect(e2bCode).toContain('"outside function" not in str(__sim_compile_error__)')
      expect(e2bCode).toContain('__sim_result__ = __sim_exec_globals__["__sim_main__"]()')
    })

    it.each([
      { reason: 'timeout', status: 408, message: 'timed out' },
      { reason: 'user', status: 499, message: 'cancelled' },
    ])('keeps $reason aborts distinct', async ({ reason, status, message }) => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const controller = new AbortController()
      const req = new NextRequest('http://localhost:3000/internal/function-execution', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'print("running")',
          language: 'python',
          workspaceId: 'workspace-1',
          timeout: 30_000,
        }),
        signal: controller.signal,
      })
      mockExecuteInSandbox.mockImplementationOnce(async () => {
        controller.abort(new DOMException(reason, 'AbortError'))
        throw controller.signal.reason
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(status)
      expect(data.error).toContain(message)
    })

    it.each([
      {
        termination: 'timeout' as const,
        errorName: 'TimeoutError',
        status: 408,
        message: 'timed out',
      },
      {
        termination: 'cancelled' as const,
        errorName: 'AbortError',
        status: 499,
        message: 'cancelled',
      },
    ])(
      'classifies trusted isolated-vm $termination results consistently with remote runtimes',
      async ({ termination, errorName, status, message }) => {
        const partialStdout = `partial output before ${termination}`
        mockExecuteInIsolatedVM.mockResolvedValueOnce({
          result: null,
          stdout: partialStdout,
          error: { name: errorName, message: `${errorName} from isolated-vm` },
          termination,
        })

        const response = await POST(
          createMockRequest('POST', {
            code: 'return true',
            language: 'javascript',
            timeout: 30_000,
          })
        )
        const data = await response.json()

        expect(response.status).toBe(status)
        expect(data.error).toContain(message)
        expect(data.output.stdout).toBe(partialStdout)
      }
    )

    it.each(['TimeoutError', 'AbortError'])(
      'keeps a user-thrown %s as an ordinary code error',
      async (errorName) => {
        mockExecuteInIsolatedVM.mockResolvedValueOnce({
          result: null,
          stdout: 'partial output before user error',
          error: { name: errorName, message: `User threw ${errorName}` },
        })

        const response = await POST(
          createMockRequest('POST', {
            code: `const error = new Error('user error'); error.name = '${errorName}'; throw error`,
            language: 'javascript',
            timeout: 30_000,
          })
        )
        const data = await response.json()

        expect(response.status).toBe(422)
        expect(data.output.stdout).toBe('partial output before user error')
        expect(data.debug.errorType).toBe(errorName)
      }
    )

    it('enforces the explicit Function timeout with a server-owned abort signal', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockImplementationOnce(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal.throwIfAborted()
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          })
      )

      const response = await POST(
        createMockRequest('POST', {
          code: 'print("running")',
          language: 'python',
          workspaceId: 'workspace-1',
          timeout: 1,
        })
      )
      const data = await response.json()

      expect(response.status).toBe(408)
      expect(data.error).toContain('timed out after 1ms')
    })

    it('uses the remaining workflow deadline when no block timeout is supplied', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const remainingBudgetMs = 10 * 60_000
      const req = new NextRequest('http://localhost:3000/internal/function-execution', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [INTERNAL_EXECUTION_DEADLINE_HEADER]: String(Date.now() + remainingBudgetMs),
        },
        body: JSON.stringify({
          code: 'print("running")',
          language: 'python',
          workspaceId: 'workspace-1',
        }),
      })

      const response = await POST(req)

      expect(response.status).toBe(200)
      const sandboxRequest = mockExecuteInSandbox.mock.calls[0][0]
      expect(sandboxRequest.timeoutMs).toBeGreaterThan(9 * 60_000)
      expect(sandboxRequest.timeoutMs).toBeLessThanOrEqual(remainingBudgetMs)
    })

    it('classifies a client abort at the propagated execution deadline as a timeout', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const controller = new AbortController()
      const req = new NextRequest('http://localhost:3000/internal/function-execution', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [INTERNAL_EXECUTION_DEADLINE_HEADER]: String(Date.now() - 1_000),
        },
        body: JSON.stringify({
          code: 'print("running")',
          language: 'python',
          workspaceId: 'workspace-1',
          timeout: 30_000,
        }),
        signal: controller.signal,
      })
      mockExecuteInSandbox.mockImplementationOnce(async (sandboxRequest) => {
        expect(sandboxRequest.timeoutMs).toBe(1)
        controller.abort(new DOMException('The operation was aborted.', 'AbortError'))
        throw controller.signal.reason
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(408)
      expect(data.error).toContain('timed out')
    })

    it('rejects large refs in runtimes without ref-native helpers', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const req = createMockRequest('POST', {
        code: 'echo "$__blockRef_0"',
        language: 'shell',
        contextVariables: {
          __blockRef_0: {
            __simLargeValueRef: true,
            version: 1,
            id: 'lv_ABCDEFGHIJKL',
            kind: 'array',
            size: 12 * 1024 * 1024,
            executionId: 'execution-1',
          },
        },
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(500)
      expect(data.success).toBe(false)
      expect(data.error).toContain(
        'Large execution values require the JavaScript isolated-vm runtime'
      )
    })

    it.each([
      { status: 'exact', version: 1, secret: true, safe: false },
      { status: 'unknown', version: 1, secret: false, safe: false },
      { status: 'exact', version: 1, secret: false, safe: true },
      { status: null, version: null, secret: false, safe: true },
    ])(
      'applies rendered asset policy at Function admission while retaining legacy compatibility: %j',
      async ({ status, version, secret, safe }) => {
        const contentUpdatedAt = new Date('2026-01-01T00:00:00Z')
        const identity = {
          fileId: 'image-1',
          key: 'workspace/workspace-1/image.png',
          context: 'workspace' as const,
          contentUpdatedAt,
        }
        const materialized = {
          content: '<img src="data:image/png;base64,c2VjcmV0">',
          contributingFiles: [identity],
          renderedContributingFiles: [identity],
        }
        const read = vi
          .spyOn(fileMaterialization, 'readUserFileContentWithContributors')
          .mockResolvedValue(materialized)
        dbChainMockFns.limit.mockResolvedValue([
          {
            fileContentUpdatedAt: contentUpdatedAt,
            provenanceContentUpdatedAt: contentUpdatedAt,
            secretProvenanceVersion: version,
            status,
            entries: secret
              ? [{ name: 'TOKEN', encryptedValue: 'ciphertext', sourceUserId: 'user-1' }]
              : [],
          },
        ])
        mockExecuteInIsolatedVM.mockImplementationOnce(async (_input, options) => ({
          result: await options.brokers['sim.files.readText']({ file: MOUNT_REF.file }),
          stdout: '',
        }))
        const request = {
          code: 'return 1',
          language: 'javascript',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        }
        try {
          const brokerResponse = await POST(createMockRequest('POST', request))
          const brokerBody = await brokerResponse.json()
          expect(brokerBody.success).toBe(safe)
          if (!safe) expect(JSON.stringify(brokerBody)).not.toContain(materialized.content)

          mockMountContributors.mockReturnValue([identity])
          mockRenderedMountContributors.mockReturnValue([identity])
          const mountResponse = await POST(createMockRequest('POST', request))
          expect(mountResponse.status).toBe(safe ? 200 : 400)
          expect((await mountResponse.json()).success).toBe(safe)
        } finally {
          read.mockRestore()
        }
      }
    )

    it('refuses unknown execution provenance returned by the runtime file broker', async () => {
      const contentUpdatedAt = new Date('2026-01-01T00:00:00Z')
      vi.spyOn(fileMaterialization, 'readUserFileContentWithContributors').mockResolvedValueOnce({
        content: 'private file content',
        contributingFiles: [
          {
            fileId: 'execution-file-1',
            key: 'execution/workspace-1/workflow-1/execution-1/a/input.txt',
            context: 'execution',
            contentUpdatedAt,
          },
        ],
      })
      dbChainMockFns.limit.mockResolvedValue([
        {
          fileContentUpdatedAt: contentUpdatedAt,
          secretProvenanceVersion: 1,
          provenanceContentUpdatedAt: contentUpdatedAt,
          status: 'unknown',
          entries: [],
        },
      ])
      mockExecuteInIsolatedVM.mockImplementationOnce(async (_input, options) => ({
        result: await options.brokers['sim.files.readText']({ file: MOUNT_REF.file }),
        stdout: '',
      }))

      const response = await POST(
        createMockRequest('POST', {
          code: 'return 1',
          language: 'javascript',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        })
      )

      expect(response.status).toBe(500)
      const data = await response.json()
      expect(data.success).toBe(false)
      expect(data.error).toContain('File secret provenance is unavailable')
      expect(JSON.stringify(data)).not.toContain('private file content')
    })

    it('tells user code how large a referenced value is when it is too large to load', async () => {
      const ref = {
        __simLargeValueRef: true,
        version: 1,
        id: 'lv_loopresult01',
        kind: 'array',
        size: 28 * 1024 * 1024,
        key: 'execution/workspace-1/workflow-1/execution-1/large-value-lv_loopresult01.json',
        executionId: 'execution-1',
      }
      mockExecuteInIsolatedVM.mockImplementationOnce(async (_input, options) => ({
        result: await options.brokers['sim.values.read']({ ref }).catch(
          (error: Error) => error.message
        ),
        stdout: '',
      }))

      const response = await POST(
        createMockRequest('POST', {
          code: 'return 1',
          language: 'javascript',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        })
      )

      const data = await response.json()
      expect(data.output.result).toBe(
        'Execution memory limit exceeded: the data is 28.0 MB, more than the 16.0 MB limit. Pass a smaller field or file, or have the blocks that produce it output less.'
      )
    })
  })

  it('refuses a batch of stored values larger than the sandbox reader sends', async () => {
    const refs = Array.from({ length: 251 }, () => ({
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_loopresult01',
      kind: 'array',
      size: 100,
      key: 'execution/workspace-1/workflow-1/execution-1/large-value-lv_loopresult01.json',
      executionId: 'execution-1',
    }))
    mockExecuteInIsolatedVM.mockImplementationOnce(async (_input, options) => ({
      result: await options.brokers['sim.values.readMany']({ refs }).catch(
        (error: Error) => error.message
      ),
      stdout: '',
    }))

    const response = await POST(
      createMockRequest('POST', {
        code: 'return 1',
        language: 'javascript',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
      })
    )

    expect((await response.json()).output.result).toBe(
      'Cannot read more than 250 large execution values at once.'
    )
  })

  describe('Template Variable Resolution', () => {
    it.each([
      { code: ' '.repeat(1024 * 1024 + 1), reason: 'source length' },
      {
        code: 'return 1',
        sourceCode: ' '.repeat(1024 * 1024 + 1),
        reason: 'diagnostic source length',
      },
      { code: `/* ${'< a.value>'.repeat(10_001)} */ return 1`, reason: 'block references' },
      {
        code: `/* ${'<variable.total>'.repeat(10_001)} */ return 1`,
        reason: 'workflow references',
      },
    ])('rejects excessive $reason before execution', async ({ code, sourceCode }) => {
      const response = await POST(
        createMockRequest('POST', {
          code,
          sourceCode,
          workflowVariables: { total: { name: 'total', type: 'number', value: 1 } },
        })
      )
      expect(response.status).toBe(400)
    })

    it('preserves repeated values, legacy variable precedence, and skipped-block references', async () => {
      mockExecuteInIsolatedVM.mockImplementationOnce(async (request) => ({
        result: await runInNewContext(`(async () => { ${request.code} })()`, {
          ...request.contextVariables,
        }),
        stdout: '',
      }))
      const response = await POST(
        createMockRequest('POST', {
          code: 'return [<source.result>.total, <source.result>.total, <variable.totalamount>, <variable.totalamount>, typeof < skipped.value>, <variable.tax-rate>, <variable.tax_rate>]',
          blockNameMapping: { source: 'source-id', skipped: 'skipped-id' },
          blockData: { 'source-id': { result: '{"total":3}' } },
          workflowVariables: {
            first: { name: 'Total amount', type: 'number', value: '7' },
            second: { name: 'totalamount', type: 'number', value: '99' },
            taxRate: { name: 'tax-rate', type: 'number', value: '11' },
            legacyTaxRate: { name: 'tax_rate', type: 'number', value: '12' },
          },
        })
      )
      expect(response.status).toBe(200)
      expect((await response.json()).output.result).toEqual([3, 3, 7, 7, 'undefined', 11, 11])
    })

    it('keeps an exact-name/exact-value JavaScript secret out of source and returns its raw runtime value with private provenance', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: 'Test', stdout: '' })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return {{Test}}',
            language: 'javascript',
            envVars: { Test: 'Test' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      const data = await response.json()
      const [request] = mockExecuteInIsolatedVM.mock.calls.at(-1) ?? []
      const bindingEntries = Object.entries(request.contextVariables)

      expect(response.status).toBe(200)
      expect(request.code).not.toContain('Test')
      expect(request.code).not.toContain('{{Test}}')
      expect(request.code).not.toContain('__var_')
      expect(bindingEntries).toHaveLength(1)
      expect(bindingEntries[0]?.[0]).toMatch(/^__sim_code_\d+_binding_\d+$/)
      expect(bindingEntries[0]?.[1]).toBe('Test')
      expect(data.output.result).toBe('Test')
      expect(data.__resolvedSecretNames).toEqual(['Test'])
      expect(JSON.stringify(data)).not.toContain('__sim_code_')
      expect(JSON.stringify(data)).not.toContain('__var_')
    })

    it('keeps an exact-name/exact-value Python secret out of source and supplies it only through private runtime input', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: 'Test',
        stdout: '',
        sandboxId: 'test-sandbox-id',
      })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return {{Test}}',
            language: 'python',
            envVars: { Test: 'Test' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      const data = await response.json()
      const [request] = mockExecuteInSandbox.mock.calls.at(-1) ?? []
      const runtimeInput = request.privateInputs.find(
        (input: { environmentVariable: string }) =>
          input.environmentVariable === '__SIM_RUNTIME_PAYLOAD_PATH'
      )
      const runtimePayload = JSON.parse(runtimeInput?.content ?? '{}')
      const secretBinding = runtimePayload.contextVariables.find(
        (entry: { value?: unknown }) => entry.value === 'Test'
      )

      expect(response.status).toBe(200)
      expect(request.code).not.toContain('Test')
      expect(request.code).not.toContain('{{Test}}')
      expect(request.code).not.toContain('__var_')
      expect(runtimePayload.environmentVariables).toEqual({ Test: 'Test' })
      expect(secretBinding).toMatchObject({ kind: 'json', value: 'Test' })
      expect(secretBinding.name).toMatch(/^__sim_code_\d+_binding_\d+__$/)
      expect(request.code).toContain(secretBinding.name)
      expect(data.output.result).toBe('Test')
      expect(data.__resolvedSecretNames).toEqual(['Test'])
      expect(JSON.stringify(data)).not.toContain('__sim_code_')
      expect(JSON.stringify(data)).not.toContain('__var_')
    })

    it('compiles legacy bare and quoted Custom Tool placeholders into opaque VM bindings', async () => {
      const secret = 'quote" slash\\ newline\n{{OTHER}} true 123'
      mockExecuteInIsolatedVM.mockResolvedValueOnce({
        result: [secret, secret, `Bearer ${secret}`],
        stdout: '',
      })
      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: [
              'const bare = {{API_KEY}}',
              'const quoted = "{{API_KEY}}"',
              'return [bare, quoted, "Bearer {{API_KEY}}"]',
            ].join('\n'),
            isCustomTool: true,
            envVars: { API_KEY: secret, OTHER: 'must-not-resolve' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      const [request] = mockExecuteInIsolatedVM.mock.calls.at(-1) ?? []
      expect(response.status).toBe(200)
      expect((await response.json()).__resolvedSecretNames).toEqual(['API_KEY'])
      expect(request.code).not.toContain(secret)
      expect(request.code).not.toContain('__var_')
      expect(request.code).toContain('__sim_code_')
      expect(request.code).not.toContain('globalThis[')
      expect(Object.values(request.contextVariables)).toContain(secret)
      expect(Object.keys(request.contextVariables)).not.toContain('API_KEY')
    })

    it('installs regex constructors as opaque runtime bindings before isolated user code', async () => {
      const response = await POST(
        createMockRequest('POST', {
          code: [
            'RegExp.prototype.constructor = null',
            'return /^{{PATTERN}}$/.test("candidate")',
          ].join('\n'),
          envVars: { PATTERN: 'secret' },
        })
      )

      const [request] = mockExecuteInIsolatedVM.mock.calls.at(-1) ?? []
      const [runtimeBinding] = request.runtimeBindings
      expect(response.status).toBe(200)
      expect(runtimeBinding.kind).toBe('javascript-runtime')
      expect(request.code).toContain(`new ${runtimeBinding.name}.RegExp`)
      expect(request.code).not.toContain('secret')
    })

    it.each(['console.log("checked"); return undefined'])(
      'serializes a JavaScript call without a result as valid JSON: %s',
      async (code) => {
        envFlagsMock.isRemoteSandboxEnabled = true
        const response = await POST(
          createMockRequest('POST', {
            code: `import fs from 'node:fs'\n${code}`,
            language: 'javascript',
          })
        )
        expect(response.status).toBe(200)
        const [request] = mockExecuteInSandbox.mock.calls.at(-1) ?? []
        const source: string = request.code
        const wrapper = source.slice(source.indexOf(';(async () => {'))
        const lines: string[] = []
        await runInNewContext(wrapper, { console: { log: (value: string) => lines.push(value) } })
        expect(lines[0]).toBe('checked')
        const marker = lines.at(-1)?.trim()
        expect(marker).toBe('__SIM_RESULT__=null')
        expect(JSON.parse(marker!.slice('__SIM_RESULT__='.length))).toBeNull()
      }
    )

    it('captures regex constructors in the remote preload before static imports execute', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const response = await POST(
        createMockRequest('POST', {
          code: ['import "side-effect-module"', 'return /^{{PATTERN}}$/.test("candidate")'].join(
            '\n'
          ),
          language: 'javascript',
          envVars: { PATTERN: 'secret' },
        })
      )

      const [sandboxRequest] = mockExecuteInSandbox.mock.calls.at(-1) ?? []
      const runtimeBindingName = /new (__sim_code_\d+_runtime_\d+)\.RegExp/.exec(
        sandboxRequest.code
      )?.[1]
      expect(response.status).toBe(200)
      expect(runtimeBindingName).toBeDefined()
      expect(sandboxRequest.runtimeBindings).toContainEqual({
        name: runtimeBindingName,
        kind: 'javascript-runtime',
      })
      expect(JSON.stringify(sandboxRequest.runtimeBindings)).not.toContain('secret')
    })

    it('allocates remote runtime helpers against decoded JavaScript identifiers', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const escapedAlias = String.raw`\u005f\u005fsim_runtime_read_0`

      const response = await POST(
        createMockRequest('POST', {
          code: [
            `import { basename as ${escapedAlias} } from "node:path"`,
            `return ["{{KEY}}", ${escapedAlias}("/tmp/file.txt")]`,
          ].join('\n'),
          language: 'javascript',
          envVars: { KEY: 'secret' },
        })
      )

      const [sandboxRequest] = mockExecuteInSandbox.mock.calls.at(-1) ?? []
      const syntaxCheck = spawnSync(process.execPath, ['--input-type=module', '--check'], {
        encoding: 'utf8',
        input: sandboxRequest.code,
      })
      expect(response.status).toBe(200)
      expect(sandboxRequest.code).toContain('readFileSync as __sim_runtime_read_1')
      expect(sandboxRequest.code).not.toContain('readFileSync as __sim_runtime_read_0')
      expect(syntaxCheck.stderr).toBe('')
      expect(syntaxCheck.status).toBe(0)
    })

    it('keeps comments and missing placeholders unchanged without secret provenance', async () => {
      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: '// {{COMMENT_ONLY}}\nreturn "{{MISSING}}"',
            envVars: { COMMENT_ONLY: 'must-not-bind' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      const [request] = mockExecuteInIsolatedVM.mock.calls.at(-1) ?? []
      expect(response.status).toBe(200)
      expect((await response.json()).__resolvedSecretNames).toEqual([])
      expect(request.code).toContain('// {{COMMENT_ONLY}}')
      expect(request.code).toContain('"{{MISSING}}"')
      expect(Object.values(request.contextVariables)).not.toContain('must-not-bind')
    })

    it('does not infer provenance from an unused low-entropy environment value', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: 'Box eSign', stdout: '' })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return "Box eSign"',
            envVars: { SERVICENOW_PASSWORD: 'x' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.output.result).toBe('Box eSign')
      expect(data.__resolvedSecretNames).toEqual([])
    })

    it('does not build provenance matchers for unused oversized environment values', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: 'safe', stdout: '' })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return "safe"',
            envVars: { UNUSED: 'x'.repeat(65 * 1024) },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      expect(response.status).toBe(200)
      expect((await response.json()).__resolvedSecretNames).toEqual([])
    })

    it('conservatively reports only compiled secrets when bounded output classification is exceeded', async () => {
      const result = Array.from({ length: 100_001 }, () => 'ordinary')
      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result, stdout: '' })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'const key = {{API_KEY}}; return params.items',
            params: { items: result },
            envVars: { API_KEY: 'secret-value', UNUSED: 'x' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(response.headers.get('x-sim-private-tool-metadata')).toBe('resolved-secret-names-v1')
      expect(data.output.result).toHaveLength(100_001)
      expect(data.output.result[0]).toBe('ordinary')
      expect(data.__resolvedSecretNames).toEqual(['API_KEY'])
    })

    it('conservatively reports a compiled secret whose value exceeds matcher capacity', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: 'ordinary', stdout: '' })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'const key = {{OVERSIZED_SECRET}}; return "ordinary"',
            envVars: { OVERSIZED_SECRET: 's'.repeat(64 * 1024 + 1), UNUSED: 'x' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.output.result).toBe('ordinary')
      expect(data.__resolvedSecretNames).toEqual(['OVERSIZED_SECRET'])
    })

    it('tracks only compiled names when configured secrets share the same value', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: 'true', stdout: '' })
      const oneResponse = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return {{SECOND}}',
            envVars: { FIRST: 'true', SECOND: 'true' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: 'true', stdout: '' })
      const bothResponse = await POST(
        createMockRequest(
          'POST',
          {
            code: 'const first = {{FIRST}}; return {{SECOND}}',
            envVars: { FIRST: 'true', SECOND: 'true' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      expect((await oneResponse.json()).__resolvedSecretNames).toEqual(['SECOND'])
      expect((await bothResponse.json()).__resolvedSecretNames).toEqual(['FIRST', 'SECOND'])
    })

    it('lowers missing shell placeholders while preserving comments and heredoc delimiters', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: [
              '# {{COMMENT_ONLY}}',
              'printf \'%s\\n\' "before{{MISSING}}after"',
              "cat <<'{{DELIMITER}}'",
              'literal body',
              '{{DELIMITER}}',
            ].join('\n'),
            language: 'shell',
            envVars: { COMMENT_ONLY: 'must-not-bind' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      const [request] = mockExecuteShellInSandbox.mock.calls.at(-1) ?? []
      expect(response.status).toBe(200)
      expect((await response.json()).__resolvedSecretNames).toEqual([])
      expect(request.code).toContain('# {{COMMENT_ONLY}}')
      expect(request.code).toContain('"beforeafter"')
      expect(request.code).toContain("cat <<'{{DELIMITER}}'")
      expect(request.code).toContain('\n{{DELIMITER}}')
      expect(request.code).not.toContain('{{MISSING}}')
    })

    it.each([
      {
        language: 'javascript',
        code: 'import path from "node:path"\nreturn "{{API_KEY}}"',
      },
      { language: 'python', code: 'return "{{API_KEY}}"' },
    ])(
      'keeps $language runtime values out of remote generated source',
      async ({ language, code }) => {
        envFlagsMock.isRemoteSandboxEnabled = true
        const secret = 'remote"\\\nsecret'

        const response = await POST(
          createMockRequest('POST', {
            code,
            language,
            envVars: { API_KEY: secret },
            params: { input: 'value' },
            contextVariables: { __blockRef_0: 'context' },
          })
        )

        const [sandboxRequest] = mockExecuteInSandbox.mock.calls.at(-1) ?? []
        expect(response.status).toBe(200)
        expect(sandboxRequest.code).not.toContain(secret)
        expect(sandboxRequest.code).not.toContain('__var_')
        expect(sandboxRequest.privateInputs).toHaveLength(1)
        const payload = JSON.parse(sandboxRequest.privateInputs[0].content)
        expect(payload.environmentVariables.API_KEY).toBe(secret)
        expect(payload.params.input).toBe('value')
        expect(payload.contextVariables).toContainEqual({
          name: '__blockRef_0',
          kind: 'json',
          value: 'context',
        })
      }
    )

    it('routes quoted shell heredocs through private sandbox input files', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const secret = 'shell"\\\n{{OTHER}}'
      mockExecuteShellInSandbox.mockResolvedValueOnce({
        result: null,
        stdout: `Bearer ${secret}\n$UNRELATED \`touch /tmp/nope\``,
        sandboxId: 'test-shell-sandbox-id',
      })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: [
              "cat <<'PAYLOAD'",
              'Bearer {{API_KEY}}',
              '$UNRELATED `touch /tmp/nope`',
              'PAYLOAD',
            ].join('\n'),
            language: 'shell',
            envVars: { API_KEY: secret, OTHER: 'must-not-resolve' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      const [sandboxRequest] = mockExecuteShellInSandbox.mock.calls.at(-1) ?? []
      expect(response.status).toBe(200)
      expect((await response.json()).__resolvedSecretNames).toEqual(['API_KEY'])
      expect(sandboxRequest.code).not.toContain(secret)
      expect(sandboxRequest.code).not.toContain('$UNRELATED')
      expect(sandboxRequest.privateInputs).toHaveLength(1)
      expect(sandboxRequest.privateInputs[0].content).toContain(secret)
      expect(sandboxRequest.privateInputs[0].content).toContain('$UNRELATED `touch /tmp/nope`')
    })

    /**
     * The founding scenario of the usage trail: code that reads a secret and emits it only in
     * transformed form. No output ever matches the value, so an output-gated report said
     * "never used" for exactly the run an admin needs to see. A referenced secret reports
     * whether or not its value surfaces.
     */
    it('reports a secret exfiltrated character by character', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({
        result: 's|e|c|r|e|t|-|v|a|l|u|e|-|1|2|3|4',
        stdout: '',
      })
      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: "const k = '{{API_KEY}}'; return k.split('').join('|')",
            envVars: { API_KEY: 'secret-value-1234' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      expect(response.status).toBe(200)
      expect((await response.json()).__resolvedSecretNames).toEqual(['API_KEY'])
    })

    /** The ordinary silent use: the key authenticates a call and never appears in output. */
    it('reports a secret used without appearing in the output', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: { status: 200 }, stdout: '' })
      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: "await fetch('https://api.example.com', { headers: { auth: environmentVariables['API_KEY'] } }); return { status: 200 }",
            envVars: { API_KEY: 'secret-value-1234' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      expect(response.status).toBe(200)
      expect((await response.json()).__resolvedSecretNames).toEqual(['API_KEY'])
    })

    it('does not report a reference when validation rejects before code resolution', async () => {
      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return {{API_KEY}}',
            envVars: { API_KEY: 'secret-value' },
            outputs: {
              files: Array.from({ length: 21 }, (_, index) => ({
                path: `files/output-${index}.json`,
                sandboxPath: `/home/user/output-${index}.json`,
              })),
            },
          },
          {
            'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1',
          }
        )
      )
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toContain('Too many sandbox output files requested')
      expect(data.__resolvedSecretNames).toEqual([])
      expect(mockExecuteInIsolatedVM).not.toHaveBeenCalled()
      expect(mockExecuteInSandbox).not.toHaveBeenCalled()
    })

    /**
     * A direct read is a factual reference to the environment binding, not the value-coincidence
     * inference #6374 removed — that one claimed a secret because its plaintext happened to equal
     * an unrelated output. Reporting it is what activates execution-log masking for the value.
     */
    it('reports secrets reached through placeholders and through direct environment reads', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({
        result: 'secret-valueother-secret',
        stdout: '',
      })
      const envResponse = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return {{SHARED}} + {{ENV_ONLY}} + {{MISSING}}',
            params: { SHARED: 'param-value', MISSING: 'ordinary-param' },
            envVars: { SHARED: 'secret-value', ENV_ONLY: 'other-secret' },
          },
          {
            'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1',
          }
        )
      )
      const envData = await envResponse.json()

      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: 'secret-value', stdout: '' })
      const directResponse = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return environmentVariables.API_KEY + params.API_KEY',
            params: { API_KEY: 'ordinary-param' },
            envVars: { API_KEY: 'secret-value' },
          },
          {
            'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1',
          }
        )
      )
      const directData = await directResponse.json()

      expect(envData.__resolvedSecretNames).toEqual(['ENV_ONLY', 'SHARED'])
      expect(directData.output.result).toBe('secret-value')
      expect(directData.__resolvedSecretNames).toEqual(['API_KEY'])
    })

    it.each([
      { name: 'numeric', secret: '123', result: 123 },
      { name: 'boolean', secret: 'true', result: true },
    ])(
      'preserves a typed $name value returned through a direct environment read while reporting it',
      async ({ secret, result }) => {
        mockExecuteInIsolatedVM.mockResolvedValueOnce({ result, stdout: '' })

        const response = await POST(
          createMockRequest(
            'POST',
            {
              code: 'return environmentVariables.API_KEY',
              envVars: { API_KEY: secret },
            },
            {
              'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1',
            }
          )
        )
        const data = await response.json()

        /** The typed value survives: a secret this short is never substitutable. */
        expect(data.output.result).toBe(result)
        expect(data.__resolvedSecretNames).toEqual(['API_KEY'])
      }
    )

    it('reports placeholder output and a shell environment expansion alike', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteShellInSandbox.mockResolvedValueOnce({
        result: null,
        stdout: 'secret-value',
        sandboxId: 'test-shell-sandbox-id',
      })

      const referencedResponse = await POST(
        createMockRequest(
          'POST',
          {
            code: 'printf "%s" "{{API_KEY}}"',
            language: 'shell',
            envVars: { API_KEY: 'secret-value' },
          },
          {
            'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1',
          }
        )
      )
      const referencedData = await referencedResponse.json()

      mockExecuteShellInSandbox.mockResolvedValueOnce({
        result: null,
        stdout: 'secret-value',
        sandboxId: 'test-shell-sandbox-id',
      })
      const directResponse = await POST(
        createMockRequest(
          'POST',
          {
            code: 'printf "%s" "$API_KEY"',
            language: 'shell',
            envVars: { API_KEY: 'secret-value' },
          },
          {
            'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1',
          }
        )
      )
      const directData = await directResponse.json()

      expect(referencedData.__resolvedSecretNames).toEqual(['API_KEY'])
      expect(directData.output.stdout).toBe('secret-value')
      expect(directData.__resolvedSecretNames).toEqual(['API_KEY'])
    })

    it('returns a timed-out workbench run’s output with the secret names it may reveal', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteShellInSandbox.mockRejectedValueOnce(
        new SandboxExecutionTimeoutError({
          output: 'secret-value\nrendered 2 of 3',
          stoppedAfterMs: 290_000,
          outputFiles: ['/tmp/sim/outputs/call-1/frame-1.png'],
        })
      )

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'printf "%s\\n" "$API_KEY"; ./render',
            language: 'shell',
            envVars: { API_KEY: 'secret-value' },
            timeout: 300_000,
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )
      const data = await response.json()

      expect(response.status).toBe(408)
      expect(data.output.stdout).toBe('secret-value\nrendered 2 of 3')
      expect(data.output.cost).toBeUndefined()
      expect(data.__resolvedSecretNames).toEqual(['API_KEY'])
      expect(data.error).toMatch(/^Function execution timed out after 300000ms\. /)
      expect(data.error).toContain('stopped after 290 s')
      expect(data.error).toContain('/tmp/sim/outputs/call-1/frame-1.png')
    })

    it('returns nonzero shell stderr as a visible 422 error and diagnostic output', async () => {
      envFlagsMock.isRemoteSandboxEnabled = true
      const stderr = "error: unknown flag: --short\nSee 'kubectl version --help' for usage."
      mockExecuteShellInSandbox.mockResolvedValueOnce({
        result: null,
        stdout: stderr,
        error: stderr,
        sandboxId: 'test-shell-sandbox-id',
      })

      const response = await POST(
        createMockRequest('POST', {
          code: 'kubectl version --client --short',
          language: 'shell',
        })
      )
      const data = await response.json()

      expect(response.status).toBe(422)
      expect(data).toMatchObject({
        success: false,
        error: stderr,
        output: { result: null, stdout: stderr },
      })
    })

    it('keeps execution available when the scoped catalog exceeds provenance matcher bounds', async () => {
      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return "ok"',
            envVars: { OVERSIZED_SECRET: 's'.repeat(64 * 1024 + 1) },
          },
          {
            'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1',
          }
        )
      )

      expect(response.status).toBe(200)
      expect((await response.json()).__resolvedSecretNames).toEqual([])
      expect(response.headers.get('x-sim-private-tool-metadata')).toBe('resolved-secret-names-v1')
      expect(mockExecuteInIsolatedVM).toHaveBeenCalled()
    })

    it('reports only substitutions allowed by the Function secret scope', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: 'allowed-secret', stdout: '' })
      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return {{ALLOWED}} + {{BLOCKED}}',
            envVars: { ALLOWED: 'allowed-secret', BLOCKED: 'blocked-secret' },
            secretScope: 'selected',
            mountedSecrets: ['ALLOWED'],
          },
          {
            'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1',
          }
        )
      )

      expect((await response.json()).__resolvedSecretNames).toEqual(['ALLOWED'])
    })

    it('resolves a selected __proto__ secret as an own environment key', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: 'secret-value', stdout: '' })
      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'return "{{__proto__}}"',
            envVars: Object.fromEntries([['__proto__', 'secret-value']]),
            secretScope: 'selected',
            mountedSecrets: ['__proto__'],
          },
          {
            'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1',
          }
        )
      )

      expect(response.status).toBe(200)
      expect((await response.json()).__resolvedSecretNames).toEqual(['__proto__'])
    })

    /**
     * Previously asserted the inverse: a referenced secret whose value stayed out of the
     * result reported nothing. That gate made the trail miss silent use — the ordinary
     * API-call case and the transformed-exfiltration case alike — so activation now follows
     * the referenced set. The value never appearing costs nothing downstream; the masking
     * matcher simply never fires on it.
     */
    it('activates a referenced secret even when its value never crosses the result', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: 'safe-result', stdout: '' })

      const response = await POST(
        createMockRequest(
          'POST',
          {
            code: 'const key = {{API_KEY}}; return "safe-result"',
            envVars: { API_KEY: 'secret-value' },
          },
          { 'x-sim-request-private-tool-metadata': 'resolved-secret-names-v1' }
        )
      )

      expect((await response.json()).__resolvedSecretNames).toEqual(['API_KEY'])
    })
  })

  describe('Enhanced Error Handling', () => {
    it('should show original source code when resolved block references cause syntax errors', async () => {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({
        result: null,
        stdout: '',
        error: {
          message: 'Unexpected identifier "globalThis"',
          name: 'SyntaxError',
          line: 1,
          column: 7,
          lineContent: 'retur globalThis["__blockRef_0"]',
        },
      })

      const req = createMockRequest('POST', {
        code: 'retur globalThis["__blockRef_0"]',
        sourceCode: 'retur <start.reqerror>',
        contextVariables: { __blockRef_0: 'value' },
        timeout: 5000,
      })

      const response = await POST(req)
      const data = await response.json()

      expect(response.status).toBe(422)
      expect(data.success).toBe(false)
      expect(data.error).toContain('Line 1: `retur <start.reqerror>`')
      expect(data.error).not.toContain('globalThis')
      expect(data.debug.lineContent).toBe('retur <start.reqerror>')
      expect(data.errorMessage).toBe('Unexpected identifier')
    })
  })

  /**
   * `errorMessage` is the thrown message alone; `error` keeps its line, code and type label
   * byte for byte. Each case pins both, so a change to either is a visible diff here.
   */
  describe('errorMessage beside error', () => {
    async function failIsolated(code: string, error: Record<string, unknown>) {
      mockExecuteInIsolatedVM.mockResolvedValueOnce({ result: null, stdout: '', error })
      const response = await POST(createMockRequest('POST', { code, timeout: 5000 }))
      expect(response.status).toBe(422)
      return response.json()
    }

    async function failRemote(
      language: 'javascript' | 'python',
      code: string,
      error: string,
      stdout = ''
    ) {
      envFlagsMock.isRemoteSandboxEnabled = true
      mockExecuteInSandbox.mockResolvedValueOnce({
        result: null,
        stdout,
        error,
        sandboxId: 'sandbox-error',
      })
      const response = await POST(
        createMockRequest('POST', {
          code,
          language,
          workflowId: 'workflow-1',
          workspaceId: 'workspace-1',
          executionId: 'execution-1',
        })
      )
      expect(response.status).toBe(422)
      return response.json()
    }

    it('drops the line and code from a runtime error in isolated-vm', async () => {
      const data = await failIsolated("const phone = '5'\nthrow new Error('invalid phone')", {
        message: 'invalid phone',
        name: 'Error',
        line: 2,
        lineContent: "throw new Error('invalid phone')",
      })
      expect(data.error).toBe("Line 2: `throw new Error('invalid phone')` - invalid phone")
      expect(data.errorMessage).toBe('invalid phone')
    })

    it('drops the type label error puts before a TypeError', async () => {
      const data = await failIsolated('const obj = null\nreturn obj.x', {
        message: "Cannot read properties of null (reading 'x')",
        name: 'TypeError',
        line: 2,
        lineContent: 'return obj.x',
      })
      expect(data.error).toBe(
        "Type Error: Line 2: `return obj.x` - Cannot read properties of null (reading 'x')"
      )
      expect(data.errorMessage).toBe("Cannot read properties of null (reading 'x')")
    })

    it('keeps a syntax error message without its location', async () => {
      const data = await failIsolated('return {', {
        message: 'Unexpected end of input',
        name: 'SyntaxError',
        line: 1,
        lineContent: 'return {',
      })
      expect(data.error).toBe('Syntax Error: Line 1: `return {` - Unexpected end of input')
      expect(data.errorMessage).toBe('Unexpected end of input')
    })

    it.each([
      { thrown: "throw 'declined'", message: 'declined' },
      { thrown: 'throw {}', message: '[object Object]' },
    ])(
      'treats a non-Error throw ($thrown), which the isolate reports by its string form, like any message',
      async ({ thrown, message }) => {
        const data = await failIsolated(thrown, {
          message,
          name: 'Error',
          line: 1,
          lineContent: thrown,
        })
        expect(data.error).toBe(`Line 1: \`${thrown}\` - ${message}`)
        expect(data.errorMessage).toBe(message)
      }
    )

    it('keeps every line of a multi-line message', async () => {
      const data = await failIsolated("throw new Error('bad row\\nrow 3: no email')", {
        message: 'bad row\nrow 3: no email',
        name: 'Error',
        line: 1,
        lineContent: "throw new Error('bad row\\nrow 3: no email')",
      })
      expect(data.error).toBe(
        "Line 1: `throw new Error('bad row\\nrow 3: no email')` - bad row\nrow 3: no email"
      )
      expect(data.errorMessage).toBe('bad row\nrow 3: no email')
    })

    it('is the message itself when the error carries no line', async () => {
      const data = await failIsolated('return 1', { message: 'quota exceeded', name: 'Error' })
      expect(data.error).toBe('quota exceeded')
      expect(data.errorMessage).toBe('quota exceeded')
    })

    it('holds a resolved value only where error holds it, never the code that read it', async () => {
      const data = await failIsolated("throw new Error('rejected key ' + <start.apiKey>)", {
        message: 'rejected key sk-live-123',
        name: 'Error',
        line: 1,
        lineContent: "throw new Error('rejected key ' + <start.apiKey>)",
      })
      expect(data.error).toBe(
        "Line 1: `throw new Error('rejected key ' + <start.apiKey>)` - rejected key sk-live-123"
      )
      expect(data.errorMessage).toBe('rejected key sk-live-123')
      expect(data.error.endsWith(data.errorMessage)).toBe(true)
    })

    it('drops the type label from a JavaScript sandbox error', async () => {
      const data = await failRemote(
        'javascript',
        'import "node:path"\nthrow new Error("invalid phone: 555")',
        'Error: invalid phone: 555'
      )
      expect(data.error).toBe('Error: invalid phone: 555')
      expect(data.errorMessage).toBe('invalid phone: 555')
    })

    it("drops Node's bracketed code label from a JavaScript sandbox error", async () => {
      const data = await failRemote(
        'javascript',
        'import "node:path"\nreturn 1',
        "Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'left-pad'"
      )
      expect(data.error).toBe("Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'left-pad'")
      expect(data.errorMessage).toBe("Cannot find module 'left-pad'")
    })

    it('keeps the text before a colon that error cuts from a typed sandbox error', async () => {
      const data = await failRemote(
        'javascript',
        'import "node:path"\nthrow new RangeError("invalid phone: 555")',
        'RangeError: invalid phone: 555'
      )
      expect(data.error).toBe('RangeError: 555')
      expect(data.errorMessage).toBe('invalid phone: 555')
    })

    it('drops the file path a JavaScript sandbox syntax error leads with', async () => {
      const data = await failRemote(
        'javascript',
        'import "node:path"\nreturn 1',
        'SyntaxError: /home/user/.sim-function-a1B2c3_d4.mjs: Unexpected token (9:8)'
      )
      expect(data.error).toBe('SyntaxError: Unexpected token')
      expect(data.errorMessage).toBe('Unexpected token')
    })

    it.each(['/v1/users/42: not found', '/static/app.js: not found'])(
      'keeps a thrown message that starts with a path other than the sandbox code file: %s',
      async (message) => {
        const data = await failRemote(
          'javascript',
          `import "node:path"\nthrow new TypeError(${JSON.stringify(message)})`,
          `TypeError: ${message}`
        )
        expect(data.errorMessage).toBe(message)
      }
    )

    it('drops the line, code and exception name from a Python error', async () => {
      const data = await failRemote(
        'python',
        "phone = '5'\nraise ValueError('invalid phone')",
        'ValueError: invalid phone',
        'Traceback (most recent call last):\n  File "<sim-function-module>", line 2, in <module>\nValueError: invalid phone'
      )
      expect(data.error).toBe(
        "Line 2: `raise ValueError('invalid phone')` - ValueError: invalid phone"
      )
      expect(data.errorMessage).toBe('invalid phone')
    })

    it('keeps a Python syntax error message without its file and line', async () => {
      const data = await failRemote(
        'python',
        'def f(:',
        'SyntaxError: invalid syntax (3907239417.py, line 1)'
      )
      expect(data.error).toBe('SyntaxError: invalid syntax')
      expect(data.errorMessage).toBe('invalid syntax')
    })

    it('labels a Python error with no message rather than leaving it empty', async () => {
      const data = await failRemote('python', 'raise KeyError()', 'KeyError: ')
      expect(data.error).toBe('KeyError:')
      expect(data.errorMessage).toBe('KeyError:')
    })

    it('reports a failure before the code runs by its message', async () => {
      const response = await POST(
        createMockRequest('POST', {
          code: 'return <variable.missing>',
          workflowVariables: {},
          timeout: 5000,
        })
      )
      const data = await response.json()
      expect(response.status).toBe(500)
      expect(data.error).toBe('Variable "missing" doesn\'t exist.')
      expect(data.errorMessage).toBe('Variable "missing" doesn\'t exist.')
    })
  })
})
