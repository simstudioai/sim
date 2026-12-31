import { describe, expect, it } from 'vitest'
import { isPathInSchema } from '@/executor/utils/block-reference'
import { getConsentTool } from '@/tools/ketch/get_consent'
import { elevenLabsSttTool, geminiSttTool } from '@/tools/stt'
import { mapTool } from '@/tools/tavily/map'
import {
  azureTtsTool,
  cartesiaTtsTool,
  deepgramTtsTool,
  elevenLabsTtsUnifiedTool,
  googleTtsTool,
  openaiTtsTool,
  playhtTtsTool,
} from '@/tools/tts'
import type { ToolConfig } from '@/tools/types'

/** References that validated against the production output schemas must keep validating. */
const SAVED_REFERENCES: Array<[string, string[], ToolConfig['outputs']]> = [
  ['Tavily Map', ['results[0]', 'url'], mapTool.outputs],
  ['Tavily Map', ['results', '0', 'url'], mapTool.outputs],
  ['Ketch Get Consent', ['vendors', 'someVendor'], getConsentTool.outputs],
  ['Ketch Get Consent', ['vendors', 'someVendor', 'status'], getConsentTool.outputs],
  ['ElevenLabs STT', ['confidence'], elevenLabsSttTool.outputs],
  ['Gemini STT', ['segments'], geminiSttTool.outputs],
  ['Gemini STT', ['duration'], geminiSttTool.outputs],
  ['Gemini STT', ['confidence'], geminiSttTool.outputs],
  ['Azure TTS', ['duration'], azureTtsTool.outputs],
  ['Cartesia TTS', ['duration'], cartesiaTtsTool.outputs],
  ['Deepgram TTS', ['duration'], deepgramTtsTool.outputs],
  ['ElevenLabs TTS', ['duration'], elevenLabsTtsUnifiedTool.outputs],
  ['Google TTS', ['duration'], googleTtsTool.outputs],
  ['OpenAI TTS', ['duration'], openaiTtsTool.outputs],
  ['PlayHT TTS', ['duration'], playhtTtsTool.outputs],
]

describe('saved references into reshaped tool outputs', () => {
  it.each(SAVED_REFERENCES)('%s still accepts %j', (_name, path, outputs) => {
    expect(isPathInSchema(outputs, path)).toBe(true)
  })
})
