import { describe, expect, it } from 'vitest'
import { slackCanvasTool } from '@/tools/slack/canvas'
import { slackEditCanvasTool } from '@/tools/slack/edit_canvas'

const auth = { accessToken: 'test-token' }

describe('shared Slack Canvas operations', () => {
  it('preserves the create endpoint, channel tab, and returned canvas ID', async () => {
    expect(
      slackCanvasTool.request.body!({ ...auth, channel: 'C1', title: 'Notes', content: '# Notes' })
    ).toEqual({
      title: 'Notes',
      channel_id: 'C1',
      document_content: { type: 'markdown', markdown: '# Notes' },
    })
    expect(
      (await slackCanvasTool.transformResponse!(Response.json({ ok: true, canvas_id: 'F1' })))
        .output
    ).toEqual({ canvas_id: 'F1' })
    await expect(
      slackCanvasTool.transformResponse!(
        Response.json({ ok: false, error: 'canvas_creation_failed', detail: 'Invalid Markdown' })
      )
    ).rejects.toThrow('Invalid Markdown')
    await expect(slackCanvasTool.transformResponse!(Response.json({ ok: true }))).rejects.toThrow()
  })
  it('fails before requests for incomplete edits', () => {
    for (const operation of ['insert_after', 'insert_before', 'delete'] as const) {
      expect(() =>
        slackEditCanvasTool.request.body!({ ...auth, canvasId: 'F1', operation, content: 'Test' })
      ).toThrow('Section ID')
    }
    expect(() =>
      slackEditCanvasTool.request.body!({ ...auth, canvasId: 'F1', operation: 'rename' })
    ).toThrow()
    expect(() =>
      slackEditCanvasTool.request.body!({ ...auth, canvasId: 'F1', operation: 'replace' })
    ).toThrow()
  })
  it.each(['', ' ', '\n\t'])('rejects blank replacement content %j', (content) => {
    expect(() =>
      slackEditCanvasTool.request.body!({ ...auth, canvasId: 'F1', operation: 'replace', content })
    ).toThrow('Markdown content is required')
  })
  it('preserves meaningful Markdown indentation and line breaks', () => {
    const content = '    code block\n\n'
    expect(
      slackEditCanvasTool.request.body!({ ...auth, canvasId: 'F1', operation: 'replace', content })
    ).toMatchObject({ changes: [{ document_content: { type: 'markdown', markdown: content } }] })
  })
})
