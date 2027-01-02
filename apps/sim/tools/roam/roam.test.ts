/**
 * Request shapes Roam rejects or reads differently than a naive build would send: a chat named
 * more than one way (400), DM user IDs as repeated query parameters, `sync` alongside `sendAt`
 * (400), an `ascending=false` that silently reverses history order, and the empty 204 a
 * meeting-link update answers with.
 */
import { jsonResponse } from '@sim/testing/helpers/http'
import { describe, expect, it } from 'vitest'
import { RoamBlock } from '@/blocks/blocks/roam'
import { roamGetChatHistoryTool } from '@/tools/roam/get_chat_history'
import { roamGetTranscriptTool } from '@/tools/roam/get_transcript'
import { roamSendMessageTool } from '@/tools/roam/send_message'
import { roamUpdateMeetingLinkTool } from '@/tools/roam/update_meeting_link'
import type { ToolConfig } from '@/tools/types'

const TOKEN = { accessToken: 'rmp-test' }

function requestBody(tool: ToolConfig, params: Record<string, unknown>) {
  const body = tool.request.body
  if (typeof body !== 'function') throw new Error(`${tool.id} has no request body`)
  return body({ ...TOKEN, ...params })
}

function requestUrl(tool: ToolConfig, params: Record<string, unknown>) {
  const url = tool.request.url
  return new URL(typeof url === 'function' ? url({ ...TOKEN, ...params }) : url)
}

function transform(tool: ToolConfig) {
  const transformResponse = tool.transformResponse
  if (!transformResponse) throw new Error(`${tool.id} has no transformResponse`)
  return transformResponse
}

/** What the tool receives from the block: raw inputs under the block's mapped params. */
function throughBlock(inputs: Record<string, unknown>) {
  return { ...TOKEN, ...inputs, ...RoamBlock.tools.config?.params?.({ ...inputs }) }
}

describe('Roam chat destination', () => {
  it('sends exactly the one destination given', () => {
    expect(requestBody(roamSendMessageTool, { groupId: ' g-1 ', text: 'Deployed' })).toEqual({
      groupId: 'g-1',
      text: 'Deployed',
      sync: true,
    })
    expect(requestBody(roamSendMessageTool, { userIds: 'u-1, u-2', text: 'hi' })).toMatchObject({
      userIds: ['u-1', 'u-2'],
    })
  })

  it.each([
    ['none', {}],
    ['two', { chatId: 'c-1', groupId: 'g-1' }],
  ])('refuses %s, which Roam would answer with a 400', (_label, destination) => {
    expect(() => requestBody(roamSendMessageTool, { ...destination, text: 'hi' })).toThrow(
      /exactly one/
    )
    expect(() => requestUrl(roamGetChatHistoryTool, destination)).toThrow(/exactly one/)
  })

  it('reads a DM by repeating userIds in the query', () => {
    const url = requestUrl(roamGetChatHistoryTool, { userIds: '["u-1","u-2"]' })
    expect(url.searchParams.getAll('userIds')).toEqual(['u-1', 'u-2'])
  })
})

describe('Roam scheduled messages', () => {
  it('omits sync when scheduling, since Roam rejects the two together', () => {
    const body = requestBody(roamSendMessageTool, {
      chatId: 'c-1',
      text: 'Standup in 15',
      sendAt: '2026-12-15T09:15:00Z',
    })
    expect(body).toEqual({ chatId: 'c-1', text: 'Standup in 15', sendAt: '2026-12-15T09:15:00Z' })
  })
})

describe('Roam chat history order from the block', () => {
  it("leaves Roam's default order when Oldest First is off", () => {
    const url = requestUrl(
      roamGetChatHistoryTool,
      throughBlock({ operation: 'roam_get_chat_history', chatId: 'c-1', ascending: false })
    )
    expect(url.searchParams.has('ascending')).toBe(false)
  })

  it('asks for oldest first when the switch is on', () => {
    const url = requestUrl(
      roamGetChatHistoryTool,
      throughBlock({ operation: 'roam_get_chat_history', chatId: 'c-1', ascending: true })
    )
    expect(url.searchParams.get('ascending')).toBe('true')
  })

  it('sends the search date fields as after and before for chat search', () => {
    const params = throughBlock({
      operation: 'roam_search_chat',
      afterDate: '2026-12-01',
      after: '2026-01-01T00:00:00Z',
    })
    expect(params.after).toBe('2026-12-01')
  })
})

describe('Roam responses', () => {
  it('reports a meeting-link update without reading the empty 204 body', async () => {
    const result = await transform(roamUpdateMeetingLinkTool)(new Response(null, { status: 204 }), {
      ...TOKEN,
      meetingLinkId: ' ml-1 ',
      name: 'Weekly sync',
    })
    expect(result.output).toEqual({ meetingLinkId: 'ml-1', updated: true })
  })

  it('maps transcript cues and joins their text in order', async () => {
    const result = await transform(roamGetTranscriptTool)(
      jsonResponse({
        id: 'm-1',
        cues: [
          { speakerId: 's-1', text: "Let's start.", start: 0, end: 3200 },
          { speakerId: 's-2', text: 'Sure.', start: 3500, end: 6100 },
        ],
      })
    )
    expect(result.output).toEqual({
      meetingId: 'm-1',
      cues: [
        { speakerId: 's-1', text: "Let's start.", start: 0, end: 3200 },
        { speakerId: 's-2', text: 'Sure.', start: 3500, end: 6100 },
      ],
      transcript: "Let's start.\nSure.",
    })
  })
})
