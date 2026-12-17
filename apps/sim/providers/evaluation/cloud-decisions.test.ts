import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@aws-sdk/credential-providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aws-sdk/credential-providers')>()),
  fromNodeProviderChain: () => async () => ({
    accessKeyId: 'AKIDDEPLOYMENT',
    secretAccessKey: 'deployment-secret',
  }),
}))

import { azureOpenAIProvider } from '@/providers/azure-openai'
import { bedrockProvider } from '@/providers/bedrock'
import type { ProviderRequest } from '@/providers/types'
import { vertexProvider } from '@/providers/vertex'

const fetchMock = vi.fn<typeof fetch>()
const pinnedFetch = vi.fn<typeof fetch>()
const evaluation = {
  state: 'Charged twice',
  questions: { billing: { type: 'noul', instructions: 'Is this about billing?' } },
}
const openaiResponse = () =>
  Response.json({
    model: 'gpt-6-luna',
    answers: [{ type: 'predicate', name: 'billing', probability: 0.9 }],
    usage: { input_tokens: 1_000_000, output_tokens: 0, total_tokens: 1_000_000 },
  })
const geminiResponse = () =>
  Response.json({
    answers: { billing: { type: 'noul', noul: 0.9, confidence: 0.9 } },
    usage: { total_input_tokens: 1_000_000, total_output_tokens: 0 },
  })
const answers = { billing: { type: 'noul', noul: 0.9 } }

function sent(mock: typeof fetchMock, index = 0) {
  const [url, init] = mock.mock.calls[index]
  return {
    url: String(url),
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)),
  }
}

describe('decision models on customer clouds', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    pinnedFetch.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValue({
      isValid: true,
      resolvedIP: '20.0.0.1',
    })
    inputValidationMockFns.mockCreatePinnedFetch.mockReturnValue(pinnedFetch)
  })

  afterEach(resetEnvFlagsMock)

  describe('Azure OpenAI', () => {
    const request: ProviderRequest = {
      model: 'azure/gpt-6-luna-decisions',
      apiKey: 'azure-key',
      evaluation,
    }

    it.each([
      'https://acme.openai.azure.com',
      'https://acme.openai.azure.com/',
      'https://acme.openai.azure.com/openai/v1/',
      'https://acme.openai.azure.com/openai/v1/responses?api-version=preview',
      'https://acme.openai.azure.com/openai/deployments/chat/chat/completions?api-version=2024-07-01',
    ])('calls the deployment through the pinned host for %s', async (azureEndpoint) => {
      pinnedFetch.mockResolvedValue(openaiResponse())
      const result = await azureOpenAIProvider.executeRequest({ ...request, azureEndpoint })
      expect(result).toMatchObject({ model: request.model, answers, cost: { input: 0.2 } })
      const { url, headers, body } = sent(pinnedFetch)
      expect(url).toBe('https://acme.openai.azure.com/openai/v1/decisions')
      expect(headers.get('api-key')).toBe('azure-key')
      expect(body.model).toBe('gpt-6-luna')
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it.each(['https://gateway.acme.com/ai', 'https://gateway.acme.com/ai/openai/v1/responses'])(
      'keeps the path of a gateway in front of Azure for %s',
      async (azureEndpoint) => {
        pinnedFetch.mockResolvedValue(openaiResponse())
        await azureOpenAIProvider.executeRequest({ ...request, azureEndpoint })
        expect(sent(pinnedFetch).url).toBe('https://gateway.acme.com/ai/openai/v1/decisions')
      }
    )
  })

  describe('Vertex AI', () => {
    const request: ProviderRequest = {
      model: 'vertex/gemini-decision-2',
      apiKey: 'access-token',
      vertexProject: 'acme-project',
      evaluation,
    }

    it.each([
      [undefined, 'aiplatform.googleapis.com', 'global'],
      ['us', 'aiplatform.us.rep.googleapis.com', 'us'],
      ['eu', 'aiplatform.eu.rep.googleapis.com', 'eu'],
    ])('sends location %s to its own endpoint', async (vertexLocation, host, location) => {
      fetchMock.mockResolvedValue(geminiResponse())
      const result = await vertexProvider.executeRequest({ ...request, vertexLocation })
      expect(result).toMatchObject({ model: request.model, answers, cost: { input: 0.1 } })
      const { url, headers, body } = sent(fetchMock)
      expect(url).toBe(
        `https://${host}/v1beta1/projects/acme-project/locations/${location}/decisions`
      )
      expect(headers.get('authorization')).toBe('Bearer access-token')
      expect(headers.has('x-goog-user-project')).toBe(false)
      expect(body.model).toBe('gemini-decision-2')
    })

    it('refuses a single region before sending the token anywhere', async () => {
      await expect(
        vertexProvider.executeRequest({ ...request, vertexLocation: 'us-central1' })
      ).rejects.toThrow('only in the global, us, or eu location')
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('names the project to bill once Google asks a personal login for it', async () => {
      fetchMock
        .mockResolvedValueOnce(
          Response.json(
            { error: { code: 403, details: [{ reason: 'USER_PROJECT_MISSING' }] } },
            { status: 403 }
          )
        )
        .mockResolvedValueOnce(geminiResponse())
      expect(await vertexProvider.executeRequest(request)).toMatchObject({ answers })
      expect(sent(fetchMock, 1).headers.get('x-goog-user-project')).toBe('acme-project')
    })

    it('reports any other refusal without asking again', async () => {
      fetchMock.mockResolvedValue(
        Response.json(
          { error: { code: 403, details: [{ reason: 'IAM_PERMISSION_DENIED' }] } },
          { status: 403 }
        )
      )
      await expect(vertexProvider.executeRequest(request)).rejects.toThrow(
        'Vertex AI evaluation failed (HTTP 403, IAM_PERMISSION_DENIED)'
      )
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('explains an input Google blocked with a successful response', async () => {
      fetchMock.mockResolvedValue(Response.json({ prompt_feedback: { block_reason: 'safety' } }))
      await expect(vertexProvider.executeRequest(request)).rejects.toThrow(
        'blocked the evaluation input (safety)'
      )
    })
  })

  describe('Bedrock', () => {
    const request: ProviderRequest = {
      model: 'bedrock/openai.gpt-6-luna-decisions',
      bedrockRegion: 'eu-west-1',
      bedrockSession: {
        credentialId: 'credential',
        accessKeyId: 'AKIDEXAMPLE',
        secretAccessKey: 'secret',
        sessionToken: 'session-token',
      },
      evaluation,
    }

    it('signs the request for the selected region with the saved credential', async () => {
      fetchMock.mockResolvedValue(openaiResponse())
      const result = await bedrockProvider.executeRequest(request)
      expect(result).toMatchObject({ model: request.model, answers, cost: { input: 0.22 } })
      const { url, headers, body } = sent(fetchMock)
      expect(url).toBe('https://bedrock-mantle.eu-west-1.api.aws/openai/v1/decisions')
      expect(headers.get('authorization')).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/eu-west-1\/bedrock-mantle\/aws4_request/
      )
      expect(headers.get('x-amz-security-token')).toBe('session-token')
      expect(body.model).toBe('openai.gpt-6-luna')
    })

    it('signs with the deployment AWS chain only where the operator lends it', async () => {
      const unsigned = { ...request, bedrockSession: undefined }
      setEnvFlags({ isHosted: false, isBedrockDeploymentCredentialsEnabled: true })
      fetchMock.mockResolvedValue(openaiResponse())
      expect(await bedrockProvider.executeRequest(unsigned)).toMatchObject({ answers })
      expect(sent(fetchMock).headers.get('authorization')).toContain('Credential=AKIDDEPLOYMENT/')

      fetchMock.mockClear()
      setEnvFlags({ isHosted: true, isBedrockDeploymentCredentialsEnabled: true })
      await expect(bedrockProvider.executeRequest(unsigned)).rejects.toThrow('your AWS access keys')
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('signs every attempt again', async () => {
      vi.useFakeTimers({ now: new Date('2026-12-17T00:00:00Z') })
      try {
        fetchMock
          .mockResolvedValueOnce(
            new Response(null, { status: 503, headers: { 'retry-after': '5' } })
          )
          .mockResolvedValueOnce(openaiResponse())
        const result = bedrockProvider.executeRequest(request)
        await vi.runAllTimersAsync()
        expect(await result).toMatchObject({ answers })
        const dates = [0, 1].map((index) => sent(fetchMock, index).headers.get('x-amz-date'))
        expect(dates[0]).not.toBe(dates[1])
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
