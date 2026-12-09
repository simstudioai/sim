import { describe, expect, it } from 'vitest'
import { chatTool } from '@/tools/huggingface/chat'

function chatUrl(provider: string, model = 'org/model-name'): string {
  const url = chatTool.request.url
  if (typeof url !== 'function') throw new Error('Hugging Face chat URL must be built per request')
  return url({ apiKey: 'hf_test', provider, model, content: 'hi' })
}

describe('Hugging Face chat routing', () => {
  it('rejects an HF Inference model with a dot segment', () => {
    expect(() => chatUrl('hf-inference', 'org/../whoami')).toThrow(/path traversal/)
  })
})
