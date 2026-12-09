import { describe, expect, it } from 'vitest'
import { modalChatCompletionTool } from '@/tools/modal/chat_completion'
import type { ModalChatCompletionParams } from '@/tools/modal/types'
import { MODAL_SHARED_INFERENCE_URL } from '@/tools/modal/utils'

const buildUrl = modalChatCompletionTool.request.url as (
  params: ModalChatCompletionParams
) => string
const buildBody = modalChatCompletionTool.request.body as (
  params: ModalChatCompletionParams
) => Record<string, unknown>

const baseParams: ModalChatCompletionParams = {
  model: 'my-endpoint.us-west.modal.direct',
  content: 'hello',
  tokenId: 'wk-1',
  tokenSecret: 'ws-2',
}

describe('modalChatCompletionTool endpoint resolution', () => {
  it('treats a blank or whitespace endpoint the same as an omitted one', () => {
    expect(buildUrl({ ...baseParams, endpointUrl: '' })).toBe(
      `${MODAL_SHARED_INFERENCE_URL}/v1/chat/completions`
    )
    expect(buildUrl({ ...baseParams, endpointUrl: '   ' })).toBe(
      `${MODAL_SHARED_INFERENCE_URL}/v1/chat/completions`
    )
  })
})

describe('modalChatCompletionTool body', () => {
  it('maps the sampling controls onto their OpenAI wire names', () => {
    const body = buildBody({ ...baseParams, maxTokens: 256, temperature: 0, topP: 0.9 })
    expect(body).toMatchObject({ max_tokens: 256, temperature: 0, top_p: 0.9 })
  })
})
