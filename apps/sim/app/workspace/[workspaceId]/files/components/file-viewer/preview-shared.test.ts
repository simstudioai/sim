import { describe, expect, it } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'
import { FileDisplayError } from '@/lib/file-parsers/display-error'
import { ZipBombError } from '@/lib/file-parsers/ooxml-limits'
import { resolvePreviewError } from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-shared'

describe('resolvePreviewError', () => {
  it.each([
    [
      'a library error',
      new Error('Invalid PDF structure.'),
      "This file is damaged or can't be displayed.",
    ],
    [
      'a viewer chunk that failed to download',
      Object.assign(new Error('Loading chunk 812 failed.'), { name: 'ChunkLoadError' }),
      "Couldn't load the viewer. Reload the page.",
    ],
    [
      'an archive over the preview limit',
      new ZipBombError('entries 9 > 1'),
      'This file is too large to preview.',
    ],
    [
      'a message written for the reader',
      new FileDisplayError('This file is password-protected.'),
      'This file is password-protected.',
    ],
  ])('words %s for the reader when rendering fails', (_case, error, reason) => {
    expect(resolvePreviewError(null, error)).toBe(reason)
  })

  it.each([
    [
      'a file the server no longer has',
      new ApiClientError({ status: 404, message: 'FileNotFoundError', body: null }),
      'This file is no longer available.',
    ],
    ['a failed request', new TypeError('Failed to fetch'), "Couldn't load this file."],
  ])('words %s for the reader when fetching fails', (_case, error, reason) => {
    expect(resolvePreviewError(error, null)).toBe(reason)
  })
})
