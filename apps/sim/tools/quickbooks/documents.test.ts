import { describe, expect, it } from 'vitest'
import {
  assertQuickBooksAttachmentExtension,
  buildQuickBooksAttachableMetadata,
  sanitizeQuickBooksFileName,
  validateQuickBooksAttachmentFileType,
} from '@/tools/quickbooks/documents_utils'
import { quickbooksReadAttachmentsTool } from '@/tools/quickbooks/read_attachments'

function attachableFaultResponse(): Response {
  return new Response(
    JSON.stringify({
      AttachableResponse: [
        {
          Fault: {
            Error: [{ code: '610', Message: 'Object Not Found', Detail: 'Attachable id 99' }],
            type: 'ValidationFault',
          },
        },
      ],
    }),
    { headers: { 'content-type': 'application/json' } }
  )
}

describe('QuickBooks attachment file guards', () => {
  it('refuses an unsupported extension from the file name alone', () => {
    expect(() => assertQuickBooksAttachmentExtension('backup.zip')).toThrow(
      'QuickBooks does not support the zip file type'
    )
    expect(() => assertQuickBooksAttachmentExtension('backup')).toThrow(
      'QuickBooks does not support an extensionless file type'
    )
    expect(() => assertQuickBooksAttachmentExtension('receipt.pdf')).not.toThrow()
  })

  it('canonicalizes a .jpg upload to image/jpeg', () => {
    expect(validateQuickBooksAttachmentFileType('photo.jpg', 'image/jpg')).toBe('image/jpeg')
    expect(validateQuickBooksAttachmentFileType('photo.jpg', 'image/pjpeg')).toBe('image/jpeg')
    expect(() => validateQuickBooksAttachmentFileType('photo.jpg', 'image/png')).toThrow(
      'QuickBooks does not support the jpg / image/png file type combination'
    )
  })

  it('reduces a traversal-shaped file name to a safe leaf', () => {
    expect(sanitizeQuickBooksFileName('../../etc/passwd', 'fallback.pdf')).toBe('passwd')
    expect(sanitizeQuickBooksFileName('..', 'fallback.pdf')).toBe('fallback.pdf')
  })

  it('builds the documented Attachable metadata for the file_metadata_01 part', () => {
    expect(
      buildQuickBooksAttachableMetadata('invoice', 'invoice-1', {
        fileName: 'receipt.pdf',
        contentType: 'application/pdf',
        note: 'Signed copy',
      })
    ).toEqual({
      AttachableRef: [{ EntityRef: { type: 'Invoice', value: 'invoice-1' } }],
      FileName: 'receipt.pdf',
      ContentType: 'application/pdf',
      Note: 'Signed copy',
    })
  })
})

describe('QuickBooks Attachable fault reporting', () => {
  it('routes attachment reads through the labelled parser', async () => {
    await expect(
      quickbooksReadAttachmentsTool.transformResponse?.(attachableFaultResponse(), {
        accessToken: 'token',
        realmId: '123',
        quickBooksEnvironment: 'sandbox',
        readMode: 'by_id',
        attachmentId: 'attachment-1',
      })
    ).rejects.toThrow(/^QuickBooks attachment read failed:/)
  })
})
