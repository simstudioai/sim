import { vi } from 'vitest'
import { openaiMockFns } from './openai.mock'

class MockChatCompletionsClient {
  chat = { completions: { create: openaiMockFns.mockChatCompletionsCreate } }
}

const mockGroq = vi.fn(MockChatCompletionsClient)
const mockCerebras = vi.fn(MockChatCompletionsClient)

/** Constructors of the mocked clients; `mockGroq.mock.calls[0][0]` is the options a client got. */
export const chatCompletionsSdksMockFns = { mockGroq, mockCerebras }

/**
 * Static mock module for `groq-sdk`. Its client shares `openaiMockFns.mockChatCompletionsCreate`, so
 * one test can drive every adapter that speaks chat completions.
 *
 * @example
 * ```ts
 * vi.mock('groq-sdk', () => groqSdkMock)
 * ```
 */
export const groqSdkMock = { default: mockGroq, Groq: mockGroq }

/** Static mock module for `@cerebras/cerebras_cloud_sdk`; shares its `create` as {@link groqSdkMock} does. */
export const cerebrasSdkMock = { default: mockCerebras, Cerebras: mockCerebras }
