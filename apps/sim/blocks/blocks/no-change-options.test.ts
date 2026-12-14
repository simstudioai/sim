/**
 * The executor hands a tool `{ ...rawInputs, ...blockParams }`, so a dropdown left on "No change"
 * stores `''` and reaches the tool raw unless the block or the tool drops it. These cases drive an
 * update through that merge to the request the provider receives.
 */
import { describe, expect, it } from 'vitest'
import { GoogleSlidesV2Block } from '@/blocks/blocks/google_slides'
import { GoogleTasksBlock } from '@/blocks/blocks/google_tasks'
import { IntercomV2Block } from '@/blocks/blocks/intercom'
import { KnowledgeBlock } from '@/blocks/blocks/knowledge'
import { ThriveV2Block } from '@/blocks/blocks/thrive'
import type { BlockConfig } from '@/blocks/types'
import { updateParagraphStyleTool } from '@/tools/google_slides/update_paragraph_style'
import { updateShapePropertiesTool } from '@/tools/google_slides/update_shape_properties'
import { updateTableCellPropertiesTool } from '@/tools/google_slides/update_table_cell_properties'
import { updateTextStyleTool } from '@/tools/google_slides/update_text_style'
import { updateTool as updateGoogleTaskTool } from '@/tools/google_tasks/update'
import { intercomUpdateContactV2Tool } from '@/tools/intercom/update_contact'
import { knowledgeUpdateChunkTool } from '@/tools/knowledge/update_chunk'
import { updateUserTool } from '@/tools/thrive/update_user'

type Inputs = Record<string, unknown>

function request(
  block: BlockConfig,
  build: ((params: never) => unknown) | undefined,
  inputs: Inputs
) {
  const mapped = block.tools.config?.params?.({ ...inputs }) ?? {}
  return build?.({ ...inputs, ...mapped } as never)
}

describe('an update with "No change" selected', () => {
  it.each([
    {
      field: 'Google Tasks status',
      block: GoogleTasksBlock,
      build: updateGoogleTaskTool.request.body,
      inputs: { operation: 'update', taskId: 't', title: 'New', status: '' },
      sent: { title: 'New' },
    },
    {
      field: 'Intercom unsubscribed',
      block: IntercomV2Block,
      build: intercomUpdateContactV2Tool.request.body,
      inputs: {
        operation: 'update_contact',
        contactId: 'c',
        name: 'New',
        role: '',
        unsubscribed_from_emails: '',
      },
      sent: { name: 'New' },
    },
    {
      field: 'Knowledge chunk enabled',
      block: KnowledgeBlock,
      build: knowledgeUpdateChunkTool.operation.input,
      inputs: {
        operation: 'update_chunk',
        knowledgeBaseId: 'kb',
        documentId: 'd',
        chunkId: 'c',
        content: 'New',
        enabled: '',
      },
      sent: { knowledgeBaseId: 'kb', documentId: 'd', chunkId: 'c', content: 'New' },
    },
    {
      field: 'Thrive role and login method',
      block: ThriveV2Block,
      build: updateUserTool.request.body,
      inputs: { operation: 'update_user', ref: 'r', firstName: 'New', role: '', loginMethod: '' },
      sent: { firstName: 'New' },
    },
  ])('does not send $field', ({ block, build, inputs, sent }) => {
    expect(JSON.parse(JSON.stringify(request(block, build, inputs)))).toEqual(sent)
  })

  describe.each([
    {
      operation: 'update_text_style',
      tool: updateTextStyleTool,
      ids: { textObjectId: 'o', textBaselineOffset: '' },
      jsonField: 'textStyleJson',
    },
    {
      operation: 'update_paragraph_style',
      tool: updateParagraphStyleTool,
      ids: { textObjectId: 'o', paragraphAlignment: '', paragraphDirection: '' },
      jsonField: 'paragraphStyleJson',
    },
    {
      operation: 'update_shape_properties',
      tool: updateShapePropertiesTool,
      ids: { shapePropsObjectId: 'o', shapeContentAlignment: '', shapeAutofitType: '' },
      jsonField: 'shapePropertiesJson',
    },
    {
      operation: 'update_table_cell_properties',
      tool: updateTableCellPropertiesTool,
      ids: { tableRangeObjectId: 'o', tableCellContentAlignment: '' },
      jsonField: 'tableCellPropertiesJson',
    },
  ])('Google Slides $operation', ({ operation, tool, ids, jsonField }) => {
    const inputs = { operation, presentationId: 'p', ...ids }

    it('refuses an empty update instead of resetting every property', () => {
      expect(() => request(GoogleSlidesV2Block, tool.request.body, inputs)).toThrow(
        'Set at least one property to update'
      )
    })

    it('limits a raw JSON update to the properties in the JSON', () => {
      const body = request(GoogleSlidesV2Block, tool.request.body, {
        ...inputs,
        [jsonField]: '{"link":{"url":"https://example.com"}}',
      }) as { requests: Record<string, { fields: string }>[] }
      expect(Object.values(body.requests[0])[0].fields).toBe('link')
    })
  })
})
