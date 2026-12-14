import { jsonResponse } from '@sim/testing'
import { describe, expect, it } from 'vitest'
import { WhatsAppBlock } from '@/blocks/blocks/whatsapp'
import { markReadTool } from '@/tools/whatsapp/mark_read'
import { sendInteractiveTool } from '@/tools/whatsapp/send_interactive'
import { sendReactionTool } from '@/tools/whatsapp/send_reaction'
import { sendTemplateTool } from '@/tools/whatsapp/send_template'
import {
  buildMediaMessageBody,
  buildMediaUploadUrl,
  buildMediaUrl,
  buildMessagesUrl,
  transformWhatsAppSendResponse,
  whatsappMediaLimitFor,
} from '@/tools/whatsapp/utils'

const maybeBlockParams = WhatsAppBlock.tools.config?.params
if (!maybeBlockParams) throw new Error('WhatsAppBlock has no params mapper')
const blockParams = maybeBlockParams

const auth = { phoneNumberId: ' 15550001111 ', accessToken: ' token ' }

describe('WhatsApp request URL and headers', () => {
  it.each(['../../999/register#', '..', '123/subscribed_apps?'])(
    'refuses a phone number ID that would leave its path segment (%s)',
    (phoneNumberId) => {
      expect(() => buildMessagesUrl(phoneNumberId)).toThrow(/phoneNumberId/)
      expect(() => buildMediaUploadUrl(phoneNumberId)).toThrow(/phoneNumberId/)
    }
  )
})

describe('sendTemplateTool body', () => {
  const base = { ...auth, phoneNumber: '+14155552671', templateName: ' hello ', languageCode: 'en' }

  it('parses a JSON string of components', () => {
    const components = [{ type: 'body', parameters: [{ type: 'text', text: 'x' }] }]
    expect(
      sendTemplateTool.request.body!({ ...base, components: JSON.stringify(components) })
    ).toMatchObject({ template: { components } })
  })

  it('rejects components that are not an array', () => {
    expect(() =>
      sendTemplateTool.request.body!({ ...base, components: '{"type":"body"}' })
    ).toThrow(/must be a JSON array/)
  })
})

describe('buildMediaMessageBody', () => {
  const base = { phoneNumber: '+14155552671' }

  it('rejects an unsupported media type', () => {
    expect(() =>
      buildMediaMessageBody({ ...base, mediaType: 'gif', mediaLink: 'https://x/a.gif' })
    ).toThrow(/Media type must be one of/)
  })

  it('supports stickers, which take no caption', () => {
    const body = buildMediaMessageBody({
      ...base,
      mediaType: 'sticker',
      mediaId: '123',
      caption: 'ignored',
    })

    expect(body).toMatchObject({ type: 'sticker' })
    expect(body.sticker).toEqual({ id: '123' })
  })

  it('requires exactly one media source', () => {
    expect(() => buildMediaMessageBody({ ...base, mediaType: 'image' })).toThrow(
      /a file, a media ID, or a media link is required/
    )
    expect(() =>
      buildMediaMessageBody({
        ...base,
        mediaType: 'image',
        mediaLink: 'https://x/a.png',
        mediaId: '123',
      })
    ).toThrow(/not both/)
  })

  it('drops caption for audio and filename for non-documents', () => {
    const audioBody = buildMediaMessageBody({
      ...base,
      mediaType: 'audio',
      mediaId: '1',
      caption: 'nope',
      filename: 'nope.mp3',
    })
    expect(audioBody.audio).toEqual({ id: '1' })

    const imageBody = buildMediaMessageBody({
      ...base,
      mediaType: 'image',
      mediaId: '1',
      caption: 'shown',
      filename: 'nope.png',
    })
    expect(imageBody.image).toEqual({ id: '1', caption: 'shown' })

    expect(
      buildMediaMessageBody({
        ...base,
        mediaType: 'document',
        mediaId: '1',
        caption: 'report',
        filename: 'q3.pdf',
      })
    ).toMatchObject({ document: { id: '1', caption: 'report', filename: 'q3.pdf' } })
  })
})

describe('sendInteractiveTool body', () => {
  const base = { ...auth, phoneNumber: '+14155552671', bodyText: 'Pick one' }
  const buttons = [{ type: 'reply', reply: { id: 'yes', title: 'Yes' } }]
  const sections = [{ title: 'Menu', rows: [{ id: 'r1', title: 'Row 1' }] }]

  it('requires a menu button label for lists', () => {
    expect(() => sendInteractiveTool.request.body!({ ...base, sections })).toThrow(
      /listButtonText is required/
    )
  })

  it('requires exactly one of buttons and sections', () => {
    expect(() => sendInteractiveTool.request.body!(base)).toThrow(/either buttons .* or sections/)
    expect(() =>
      sendInteractiveTool.request.body!({ ...base, buttons, sections, listButtonText: 'Menu' })
    ).toThrow(/not both/)
  })

  it('treats an empty array as absent', () => {
    expect(() => sendInteractiveTool.request.body!({ ...base, buttons: [] })).toThrow(
      /either buttons .* or sections/
    )
  })
})

describe('sendReactionTool body', () => {
  const base = { ...auth, phoneNumber: '+14155552671', messageId: ' wamid.abc ' }

  it('sends an empty emoji to remove a reaction', () => {
    expect(sendReactionTool.request.body!(base)).toMatchObject({
      reaction: { message_id: 'wamid.abc', emoji: '' },
    })
  })
})

describe('markReadTool body', () => {
  it('surfaces the API error message and code', async () => {
    await expect(
      markReadTool.transformResponse!(
        jsonResponse(
          { error: { message: 'Invalid parameter', code: 100, error_data: { details: 'bad id' } } },
          { status: 400 }
        )
      )
    ).rejects.toThrow('Invalid parameter — bad id (code 100)')
  })
})

describe('WhatsApp media endpoints', () => {
  it('encodes IDs so a crafted value cannot alter the path', () => {
    expect(buildMediaUrl('../messages')).toBe('https://graph.facebook.com/v25.0/..%2Fmessages')
  })
})

describe('whatsappMediaLimitFor', () => {
  it('gives stickers the tighter cap even though they are images', () => {
    expect(whatsappMediaLimitFor('image/webp').maxBytes).toBe(500 * 1024)
    expect(whatsappMediaLimitFor('IMAGE/WEBP').maxBytes).toBe(500 * 1024)
  })

  it('falls back to the document ceiling for unknown types', () => {
    expect(whatsappMediaLimitFor('application/x-thing').maxBytes).toBe(100 * 1024 * 1024)
  })
})

describe('WhatsAppBlock file param mapping', () => {
  const userFile = {
    id: 'f1',
    name: 'invoice.pdf',
    url: 'https://storage/invoice.pdf',
    size: 1024,
    type: 'application/pdf',
    key: 'execution/ws/wf/ex/invoice.pdf',
  }

  function mapParams(params: Record<string, unknown>) {
    return blockParams(params) as Record<string, unknown>
  }

  /**
   * The serializer deletes the `uploadFile`/`uploadFileRef` subblock IDs and republishes
   * the value under the `file` canonicalParamId, so the params mapper must read the
   * canonical key. Reading a subblock ID here would silently upload nothing.
   */
  it('maps the canonical file param onto the tool file param', () => {
    expect(mapParams({ operation: 'upload_media', file: userFile }).file).toEqual(userFile)
  })

  it('parses a JSON-stringified file reference from advanced mode', () => {
    expect(mapParams({ operation: 'upload_media', file: JSON.stringify(userFile) }).file).toEqual(
      userFile
    )
  })

  it('unwraps a single-element array so a file reference resolves to one file', () => {
    expect(mapParams({ operation: 'upload_media', file: [userFile] }).file).toEqual(userFile)
  })

  it('does not leak the UI-only params to the tool', () => {
    const mapped = mapParams({
      operation: 'upload_media',
      file: userFile,
      interactiveType: 'button',
      downloadMediaId: 'should-not-leak',
    })

    expect(mapped).not.toHaveProperty('interactiveType')
    expect(mapped).not.toHaveProperty('downloadMediaId')
  })

  it('maps the download media ID onto the tool mediaId param', () => {
    expect(mapParams({ operation: 'get_media', downloadMediaId: '123' }).mediaId).toBe('123')
  })

  /**
   * On an agent tool call the operation arrives only in `context`, and the model supplies the
   * tool's `mediaId` directly because `downloadMediaId` is not a tool param.
   */
  it('keeps the model mediaId for Download Media on a tool call', () => {
    const mapped = blockParams({ mediaId: 'model-media-1' }, { operation: 'get_media' }) as Record<
      string,
      unknown
    >

    expect(mapped.mediaId).toBe('model-media-1')
  })

  describe('send_media media source', () => {
    /** The canonical pair carries exactly one thing — a file. Upload basic, reference advanced. */
    it('resolves either pair member to the tool file param', () => {
      expect(mapParams({ operation: 'send_media', mediaSource: userFile }).file).toEqual(userFile)
      expect(
        mapParams({ operation: 'send_media', mediaSource: JSON.stringify(userFile) }).file
      ).toEqual(userFile)
    })

    /**
     * Media ID and media link are separate concepts, so they stay separate subblocks and pass
     * through untouched. Keeping them out of the pair is also what preserves workflows built
     * before the file upload existed.
     */
    it('passes a media ID or link through without touching the file param', () => {
      const byId = mapParams({ operation: 'send_media', mediaId: '1003383421387256' })
      expect(byId.mediaId).toBe('1003383421387256')
      expect(byId.file).toBeUndefined()

      const byLink = mapParams({ operation: 'send_media', mediaLink: 'https://legacy/a.png' })
      expect(byLink.mediaLink).toBe('https://legacy/a.png')
      expect(byLink.file).toBeUndefined()
    })
  })
})

describe('transformWhatsAppSendResponse', () => {
  it('tolerates a reaction response that omits message_status', async () => {
    const result = await transformWhatsAppSendResponse(
      jsonResponse({
        messaging_product: 'whatsapp',
        contacts: [{ input: '+14155552671', wa_id: '14155552671' }],
        messages: [{ id: 'wamid.abc' }],
      })
    )

    expect(result.output.messageId).toBe('wamid.abc')
    expect(result.output.messageStatus).toBeUndefined()
  })

  it('nulls out contact fields when WhatsApp returns no contacts', async () => {
    const result = await transformWhatsAppSendResponse(
      jsonResponse({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.abc' }] })
    )

    expect(result.output.inputPhoneNumber).toBeNull()
    expect(result.output.whatsappUserId).toBeNull()
    expect(result.output.contacts).toEqual([])
  })

  it('throws when the response carries no message ID', async () => {
    await expect(
      transformWhatsAppSendResponse(jsonResponse({ messaging_product: 'whatsapp', messages: [] }))
    ).rejects.toThrow(/did not include a message ID/)
  })

  it('falls back to the status code when the error body has no message', async () => {
    await expect(transformWhatsAppSendResponse(jsonResponse({}, { status: 503 }))).rejects.toThrow(
      'WhatsApp API error (503)'
    )
  })
})
