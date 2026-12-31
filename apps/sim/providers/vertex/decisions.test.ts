import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRequest } from '@/providers/types'
import { vertexProvider } from '@/providers/vertex'

const fetchMock = vi.fn<typeof fetch>()
const evaluation = {
  state: 'Charged twice',
  questions: { billing: { type: 'noul', instructions: 'Is this about billing?' } },
}
const geminiResponse = () =>
  Response.json({
    answers: { billing: { type: 'noul', noul: 0.9, confidence: 0.9 } },
    usage: { total_input_tokens: 1_000_000, total_output_tokens: 0 },
  })
const answers = { billing: { type: 'noul', noul: 0.9 } }

function sent(index = 0) {
  const [url, init] = fetchMock.mock.calls[index]
  return {
    url: String(url),
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)),
  }
}

describe('decision models on Vertex AI', () => {
  const request: ProviderRequest = {
    model: 'vertex/gemini-decision-2',
    apiKey: 'access-token',
    vertexProject: 'acme-project',
    evaluation,
  }

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  it.each([
    [undefined, 'aiplatform.googleapis.com', 'global'],
    ['us', 'aiplatform.us.rep.googleapis.com', 'us'],
    ['eu', 'aiplatform.eu.rep.googleapis.com', 'eu'],
  ])('sends location %s to its own endpoint', async (vertexLocation, host, location) => {
    fetchMock.mockResolvedValue(geminiResponse())
    const result = await vertexProvider.executeRequest({ ...request, vertexLocation })
    expect(result).toMatchObject({ model: request.model, answers, cost: { input: 0.1 } })
    const { url, headers, body } = sent()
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
    expect(sent(1).headers.get('x-goog-user-project')).toBe('acme-project')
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
