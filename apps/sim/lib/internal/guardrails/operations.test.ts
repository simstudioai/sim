import { workflowAuthzMockFns } from '@sim/testing'
import {
  billingAttributionMock,
  billingAttributionMockFns,
} from '@sim/testing/mocks/billing-attribution.mock'
import { billingThresholdMock } from '@sim/testing/mocks/billing-threshold.mock'
import {
  billingUsageGateCacheMock,
  billingUsageGateCacheMockFns,
} from '@sim/testing/mocks/billing-usage-gate-cache.mock'
import {
  internalAwsCredentialsMock,
  internalAwsCredentialsMockFns,
} from '@sim/testing/mocks/internal-aws-credentials.mock'
import {
  mothershipEnvironmentContextMock,
  mothershipEnvironmentContextMockFns,
} from '@sim/testing/mocks/mothership-environment-context.mock'
import { permissionCheckMock } from '@sim/testing/mocks/permission-check.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const mocks = vi.hoisted(() => ({
  authorizeCredential: vi.fn(),
  importProvenance: vi.fn(),
  isComplete: vi.fn(),
  validateHallucination: vi.fn(),
  validateJson: vi.fn(),
  validatePIIViaHttp: vi.fn(),
  validateRegex: vi.fn(),
}))

vi.mock('@/lib/auth/credential-access', () => ({
  authorizeCredentialUseForAuth: mocks.authorizeCredential,
}))
vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)
vi.mock('@/lib/billing/core/usage-gate-cache', () => billingUsageGateCacheMock)
vi.mock('@/lib/billing/threshold-billing', () => billingThresholdMock)
vi.mock('@/lib/mothership/environment-context', () => mothershipEnvironmentContextMock)
vi.mock('@/lib/guardrails/validate-hallucination', () => ({
  validateHallucination: mocks.validateHallucination,
}))
vi.mock('@/lib/guardrails/validate-json', () => ({ validateJson: mocks.validateJson }))
vi.mock('@/lib/guardrails/validate-regex', () => ({ validateRegex: mocks.validateRegex }))
vi.mock('@/lib/guardrails/validation-client', () => ({
  validatePIIViaHttp: mocks.validatePIIViaHttp,
}))
vi.mock('@/lib/permission-groups/permission-check', () => permissionCheckMock)
vi.mock('@/lib/internal/aws/credentials', () => internalAwsCredentialsMock)
vi.mock('@/lib/oauth/token-resolution', () => ({ recordCredentialAccess: vi.fn() }))

const { mockRequireBillingAttributionHeader, mockToBillingContext } = billingAttributionMockFns

mockToBillingContext.mockReturnValue({})

import { executeGuardrailsValidation } from '@/lib/internal/guardrails/operations'

const { mockPrepareCopilotEnvironmentContext } = mothershipEnvironmentContextMockFns

const { mockCheckExecutionUsageLimits } = billingUsageGateCacheMockFns
const { mockResolveAuthorizedAwsCredential } = internalAwsCredentialsMockFns

const BEDROCK_HALLUCINATION_INPUT = {
  validationType: 'hallucination',
  input: 'claim',
  knowledgeBaseId: 'knowledge-1',
  model: 'bedrock/my-inference-profile',
  bedrockAuthMode: 'credential',
  bedrockCredential: 'aws-cred',
  bedrockAccessKeyId: 'AKIAINLINEKEY0000001',
  bedrockSecretKey: 'inline-secret',
  workflowId: 'workflow-1',
}

const HALLUCINATION_CONTEXT = {
  actorUserId: 'user-1',
  executionContext: {
    workflowId: 'workflow-1',
    workspaceId: 'workspace-1',
    executionId: 'execution-1',
  },
  headers: new Headers(),
  requestId: 'request-1',
}

const AUTHORIZED_AWS_CREDENTIAL = {
  ok: true,
  credentialType: 'service_account',
  resolvedCredentialId: 'aws-cred',
  workspaceId: 'workspace-1',
}

const BILLING_ATTRIBUTION = {
  actorUserId: 'user-1',
  workspaceId: 'workspace-1',
  billingEntity: { type: 'user' as const, id: 'user-1' },
}

describe('executeGuardrailsValidation', () => {
  beforeEach(() => {
    workflowAuthzMockFns.mockAuthorizeWorkflowByWorkspacePermission.mockResolvedValue({
      allowed: true,
      workflow: { id: 'workflow-1', workspaceId: 'workspace-1' },
    })
    mockRequireBillingAttributionHeader.mockReturnValue(BILLING_ATTRIBUTION)
    mockCheckExecutionUsageLimits.mockResolvedValue({ isExceeded: false })
    mocks.importProvenance.mockResolvedValue({ success: true, matched: true })
    mocks.isComplete.mockReturnValue(true)
    mockPrepareCopilotEnvironmentContext.mockResolvedValue({
      resolvedSecretTraceRegistry: {
        importProvenanceForValueAtInputPath: mocks.importProvenance,
        isComplete: mocks.isComplete,
      },
    })
    mocks.authorizeCredential.mockResolvedValue({ ok: true })
    mocks.validateHallucination.mockResolvedValue({ passed: true, score: 8 })
    mocks.validateJson.mockReturnValue({ passed: true })
    mocks.validateRegex.mockReturnValue({ passed: true })
    mocks.validatePIIViaHttp.mockResolvedValue({ passed: true, detectedEntities: [] })
  })

  it('keeps local validators outside protected hallucination admission', async () => {
    const result = await executeGuardrailsValidation(
      { validationType: 'regex', input: 'claim', regex: '^claim$' },
      {
        actorUserId: 'user-1',
        headers: new Headers(),
        requestId: 'request-1',
      }
    )

    expect(result.output.passed).toBe(true)
    expect(mocks.validateRegex).toHaveBeenCalledOnce()
    expect(workflowAuthzMockFns.mockAuthorizeWorkflowByWorkspacePermission).not.toHaveBeenCalled()
    expect(mockRequireBillingAttributionHeader).not.toHaveBeenCalled()
  })

  it('preserves PII verdict metadata when the capability fails', async () => {
    mocks.validatePIIViaHttp.mockRejectedValueOnce(new Error('capability unavailable'))

    const result = await executeGuardrailsValidation(
      {
        validationType: 'pii',
        input: 'email a@b.com',
      },
      {
        actorUserId: 'user-1',
        headers: new Headers(),
        requestId: 'request-1',
      }
    )

    expect(result.output).toMatchObject({
      passed: false,
      validationType: 'pii',
      input: 'email a@b.com',
      error: 'PII validation failed: capability unavailable',
      detectedEntities: [],
    })
  })

  it('conceals inaccessible workflow validation as a failed verdict without provider work', async () => {
    workflowAuthzMockFns.mockAuthorizeWorkflowByWorkspacePermission.mockResolvedValueOnce({
      allowed: false,
      message: 'Workflow not found or access denied.',
    })

    const result = await executeGuardrailsValidation(
      {
        validationType: 'hallucination',
        input: 'claim',
        knowledgeBaseId: 'knowledge-1',
        model: 'gpt-4o',
        workflowId: 'workflow-1',
      },
      {
        actorUserId: 'user-1',
        headers: new Headers(),
        requestId: 'request-1',
      }
    )

    expect(result.output).toMatchObject({
      passed: false,
      error: 'Workflow not found or access denied.',
    })
    expect(mocks.validateHallucination).not.toHaveBeenCalled()
  })

  it('never treats sim-auto as a Vertex model, so a saved Vertex credential cannot make it throw', async () => {
    await expect(
      executeGuardrailsValidation(
        {
          validationType: 'hallucination',
          input: 'claim',
          knowledgeBaseId: 'knowledge-1',
          model: 'sim-auto',
          vertexCredential: 'credential-1',
          workflowId: 'workflow-1',
        },
        {
          actorUserId: 'user-1',
          executionContext: { workflowId: 'workflow-1', workspaceId: 'workspace-1' },
          headers: new Headers(),
          requestId: 'request-1',
        }
      )
    ).resolves.toMatchObject({ output: { passed: true } })
    expect(mocks.authorizeCredential).not.toHaveBeenCalled()
    expect(mocks.validateHallucination).toHaveBeenCalledOnce()
  })

  it('does not conceal cancellation during hallucination authorization', async () => {
    const controller = new AbortController()
    const abortError = new DOMException('Operation aborted', 'AbortError')
    workflowAuthzMockFns.mockAuthorizeWorkflowByWorkspacePermission.mockImplementationOnce(
      async () => {
        controller.abort()
        throw abortError
      }
    )

    await expect(
      executeGuardrailsValidation(
        {
          validationType: 'hallucination',
          input: 'claim',
          knowledgeBaseId: 'knowledge-1',
          model: 'gpt-4o',
          workflowId: 'workflow-1',
        },
        {
          actorUserId: 'user-1',
          headers: new Headers(),
          requestId: 'request-1',
          signal: controller.signal,
        }
      )
    ).rejects.toBe(abortError)
    expect(mocks.validateHallucination).not.toHaveBeenCalled()
  })

  it("scores a Bedrock check with the selected AWS credential's session, pinned to the workflow's workspace", async () => {
    mocks.authorizeCredential.mockResolvedValueOnce(AUTHORIZED_AWS_CREDENTIAL)
    mockResolveAuthorizedAwsCredential.mockResolvedValueOnce({
      accessKeyId: 'ASIASESSIONKEY000001',
      secretAccessKey: 'session-secret',
      sessionToken: 'session-token',
    })

    const result = await executeGuardrailsValidation(
      BEDROCK_HALLUCINATION_INPUT,
      HALLUCINATION_CONTEXT
    )

    expect(result.output.passed).toBe(true)
    expect(mocks.authorizeCredential).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1' }),
      expect.objectContaining({
        credentialId: 'aws-cred',
        workflowId: 'workflow-1',
        workspaceId: 'workspace-1',
        callerUserId: 'user-1',
      })
    )
    expect(mockResolveAuthorizedAwsCredential).toHaveBeenCalledWith(
      'aws-cred',
      { workspaceId: 'workspace-1', executionId: 'execution-1' },
      undefined
    )
    expect(mocks.validateHallucination).toHaveBeenCalledWith(
      expect.objectContaining({
        providerCredentials: expect.objectContaining({
          bedrockSession: {
            credentialId: 'aws-cred',
            accessKeyId: 'ASIASESSIONKEY000001',
            secretAccessKey: 'session-secret',
            sessionToken: 'session-token',
          },
        }),
      })
    )
  })

  it('refuses an AWS credential the caller may not use without falling back to inline keys', async () => {
    mocks.authorizeCredential.mockResolvedValueOnce({
      ok: false,
      error: 'Credential access denied',
    })

    await expect(
      executeGuardrailsValidation(BEDROCK_HALLUCINATION_INPUT, HALLUCINATION_CONTEXT)
    ).rejects.toMatchObject({ status: 401, body: { error: 'Credential access denied' } })
    expect(mockResolveAuthorizedAwsCredential).not.toHaveBeenCalled()
    expect(mocks.validateHallucination).not.toHaveBeenCalled()
  })

  it('fails the check when AWS refuses the credential, and reports a brief STS outage as unavailable', async () => {
    mocks.authorizeCredential.mockResolvedValue(AUTHORIZED_AWS_CREDENTIAL)
    mockResolveAuthorizedAwsCredential.mockRejectedValueOnce(new Error('AccessDenied'))
    await expect(
      executeGuardrailsValidation(BEDROCK_HALLUCINATION_INPUT, HALLUCINATION_CONTEXT)
    ).rejects.toMatchObject({
      status: 400,
      body: { error: 'Could not use the AWS credential: AccessDenied' },
    })

    mockResolveAuthorizedAwsCredential.mockRejectedValueOnce(
      Object.assign(new Error('Rate exceeded'), {
        name: 'ThrottlingException',
        $metadata: { httpStatusCode: 400 },
      })
    )
    await expect(
      executeGuardrailsValidation(BEDROCK_HALLUCINATION_INPUT, HALLUCINATION_CONTEXT)
    ).rejects.toMatchObject({ status: 503 })
    expect(mocks.validateHallucination).not.toHaveBeenCalled()
  })

  /** An egress outage while authorizing the credential says nothing about the caller or the credential. */
  it('reports an egress outage during credential authorization as unavailable', async () => {
    mocks.authorizeCredential.mockRejectedValueOnce(
      new OrchestrationError('unavailable', 'egress route down')
    )

    await expect(
      executeGuardrailsValidation(BEDROCK_HALLUCINATION_INPUT, HALLUCINATION_CONTEXT)
    ).rejects.toMatchObject({ status: 503 })
    expect(mocks.validateHallucination).not.toHaveBeenCalled()
  })
})
