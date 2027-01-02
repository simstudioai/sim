/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { imageTool } from '@/tools/openai/image'

function requestBody(params: Record<string, unknown>) {
  const { body } = imageTool.request
  if (!body) throw new Error('The image tool sends no body')
  return body({ prompt: 'a red cube', apiKey: 'key', ...params })
}

describe('openai_image retired models', () => {
  it('runs a saved DALL-E 3 block on a live model with settings that model accepts', () => {
    expect(
      requestBody({ model: 'dall-e-3', size: '1792x1024', quality: 'hd', style: 'vivid' })
    ).toEqual({
      model: 'gpt-image-2.6-sunburst',
      prompt: 'a red cube',
      size: '1536x1024',
      quality: 'high',
      n: 1,
    })
  })

  it('leaves out a quality or background OpenAI would reject', () => {
    const body = requestBody({ model: 'gpt-image-2', quality: 'ultra', background: 'blue' })
    expect(body).not.toHaveProperty('quality')
    expect(body).not.toHaveProperty('background')
  })
})
